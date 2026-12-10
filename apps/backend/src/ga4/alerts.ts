/**
 * Motor de alertas — Fase 4 (sección 5 y D9/D11/D12). Recibe los resultados
 * YA evaluados de `evaluatePropertyHealth`
 * (Fase 2) para una propiedad y dispara los emails que correspondan. Server-
 * side, sin sesión (lo llama el cron horario, `ga4/inngest-functions.ts`,
 * nunca una request de usuario) — el "acceso" que importa acá es el de LOS
 * DESTINATARIOS del email (D11), no el de quien ejecuta la función.
 *
 * Regla (D9, sección 11.1 hallazgo #1): la validación de destinatarios vive
 * ACÁ, nunca dentro de `notifications/service.ts` — ese servicio solo envía.
 */
import { eq, lt } from 'drizzle-orm';
import { db } from '../db/client.js';
import { ga4AlertHistory, ga4AlertRules } from '../db/schema.js';
import { resolvePropertyRecipients } from '../notifications/property-recipients.js';
import { childLogger } from '../lib/logger.js';
import { sendGa4AlertEmail } from '../notifications/service.js';
import { getEmailGateway } from '../notifications/resend-gateway.js';
import type { EmailGateway } from '../notifications/email-gateway.js';
import type { EventHealthResult } from './evaluator.js';
import { severityForEventHealth, type Ga4AlertSeverity } from './views.js';
import type { Ga4PropertyMapping } from './property-mapping.js';

const log = childLogger('ga4.alerts');

const DEFAULT_COOLDOWN_HOURS = 6;
const DEFAULT_MIN_SEVERITY: Exclude<Ga4AlertSeverity, 'normal'> = 'attention';

/** Orden de severidad (9.6) — nunca `normal` acá, esa nunca dispara alerta. */
const SEVERITY_RANK: Record<Exclude<Ga4AlertSeverity, 'normal'>, number> = {
  growth: 1,
  attention: 2,
  critical: 3,
};

interface EffectiveAlertRule {
  id: string;
  cooldownHours: number;
  enabled: boolean;
  minSeverity: Exclude<Ga4AlertSeverity, 'normal'>;
}

/**
 * `ga4_alert_rules` es OPCIONAL por diseño (ver el comentario de la tabla en
 * db/schema.ts) — sin fila, se aplica este default embebido en código, así
 * las alertas funcionan de entrada sin pantalla de configuración (que esta
 * fase del plan no pide). El `id` sentinel `default:<alias>` es el que
 * después ancla el cooldown en `ga4_alert_history` para ese alias.
 */
async function resolveAlertRule(propertyAlias: string): Promise<EffectiveAlertRule> {
  const [row] = await db.select().from(ga4AlertRules).where(eq(ga4AlertRules.propertyAlias, propertyAlias));
  if (!row) {
    return { id: `default:${propertyAlias}`, cooldownHours: DEFAULT_COOLDOWN_HOURS, enabled: true, minSeverity: DEFAULT_MIN_SEVERITY };
  }
  return { id: row.id, cooldownHours: row.cooldownHours, enabled: row.enabled, minSeverity: row.minSeverity };
}

/**
 * Cooldown atómico — mismo patrón que `consumeElementPick`
 * (`browser/element-picks.ts`): la condición de "cooldown vencido" va DENTRO
 * del `WHERE` del `onConflictDoUpdate`, nunca en un SELECT previo seguido de
 * un UPDATE separado. Sin fila previa, el INSERT simple procede (siempre se
 * manda la primera alerta de esa combinación); con fila previa, el UPDATE
 * solo aplica si ya venció el cooldown — devuelve `true` (se puede mandar)
 * solo si el INSERT o el UPDATE realmente escribieron una fila.
 */
async function claimAlertSlot(
  rule: EffectiveAlertRule,
  organizationId: string,
  propertyAlias: string,
  eventName: string,
  now: Date
): Promise<boolean> {
  const cooldownCutoff = new Date(now.getTime() - rule.cooldownHours * 60 * 60 * 1000);
  const claimed = await db
    .insert(ga4AlertHistory)
    .values({ ruleId: rule.id, organizationId, propertyAlias, eventName, lastSentAt: now })
    .onConflictDoUpdate({
      target: [ga4AlertHistory.ruleId, ga4AlertHistory.propertyAlias, ga4AlertHistory.eventName],
      set: { lastSentAt: now },
      where: lt(ga4AlertHistory.lastSentAt, cooldownCutoff),
    })
    .returning();
  return claimed.length > 0;
}

/**
 * Destinatarios (D11, reconciliado con la regla de Fase 4 y `REQUIREMENTS.md`):
 * `property_access` viewer+ sobre el alias ∪ owners/admins de la organización,
 * filtrados por `notifyGa4Alerts` (default ON). Ver `notifications/property-recipients.ts`.
 */
function resolveGa4AlertRecipients(propertyAlias: string, organizationId: string): Promise<string[]> {
  return resolvePropertyRecipients(propertyAlias, organizationId, 'notifyGa4Alerts');
}

export interface Ga4AlertRunSummary {
  sent: number;
  skipped: number;
}

/**
 * Punto de entrada — llamado desde `ga4/inngest-functions.ts` justo después
 * de `evaluatePropertyHealth` para cada propiedad de la corrida horaria.
 * `sin_datos`/`normal` (sin `anomalousRise`) nunca disparan alerta
 * (`severityForEventHealth` ya devuelve `null`/`'normal'` para esos casos).
 * `growth` (`anomalousRise`) queda visible en el dashboard pero, con el
 * `minSeverity` default (`'attention'`), NO dispara alerta — una regla
 * explícita puede bajar el umbral a `'growth'` si se quiere.
 */
export async function detectAndSendGa4Alerts(
  mapping: Ga4PropertyMapping,
  results: EventHealthResult[],
  now: Date = new Date(),
  gateway: EmailGateway = getEmailGateway()
): Promise<Ga4AlertRunSummary> {
  const rule = await resolveAlertRule(mapping.propertyAlias);
  if (!rule.enabled) {
    return { sent: 0, skipped: results.length };
  }

  let sent = 0;
  let skipped = 0;

  for (const result of results) {
    const severity = severityForEventHealth(result.status, result.anomalousRise);
    if (!severity || severity === 'normal') {
      skipped++;
      continue;
    }
    if (SEVERITY_RANK[severity] < SEVERITY_RANK[rule.minSeverity]) {
      skipped++;
      continue;
    }

    const claimed = await claimAlertSlot(rule, mapping.organizationId, mapping.propertyAlias, result.eventName, now);
    if (!claimed) {
      skipped++;
      continue;
    }

    const recipients = await resolveGa4AlertRecipients(mapping.propertyAlias, mapping.organizationId);
    if (recipients.length === 0) {
      log.info(
        { alias: mapping.propertyAlias, eventName: result.eventName },
        'alerta GA4 con cooldown consumido pero sin destinatarios con la preferencia activa'
      );
      skipped++;
      continue;
    }

    try {
      await sendGa4AlertEmail(recipients, { propertyAlias: mapping.propertyAlias, eventName: result.eventName, severity }, gateway);
      sent++;
    } catch (error) {
      log.error({ alias: mapping.propertyAlias, eventName: result.eventName, err: error }, 'no se pudo enviar la alerta GA4');
      skipped++;
    }
  }

  return { sent, skipped };
}
