/**
 * Servicio de notificaciones por email — interfaz genérica (ver
 * ARCHITECTURE.md). Solo email en esta
 * versión (ver REQUIREMENTS.md, "alcance cerrado").
 *
 * Estas tres funciones son la superficie pública; ninguna importa el SDK de
 * un proveedor — eso vive únicamente en src/notifications/resend-gateway.ts
 * (ver CONVENTIONS.md, regla de nomenclatura).
 *
 * `sendRollbackEmail` debería notificar a "todos los usuarios con acceso a
 * la propiedad" (ARCHITECTURE.md 17.4), pero el sistema no tiene ninguna
 * tabla de control de acceso por propiedad (RBAC está explícitamente fuera
 * de alcance, ver REQUIREMENTS.md) — se simplifica a "todos los usuarios
 * con preferencias de notificación registradas". Es una limitación real del
 * modelo de datos actual, no una decisión de producto.
 *
 * `sendApprovalReadyEmail` la dispara `notifyIfWorkspaceQaComplete`
 * (src/qa/approval-ready-detector.ts) — gap real cerrado (pedido explícito
 * del usuario): antes quedaba implementada sin que nada del código la
 * llamara, porque el bucle de QA corre por item (src/qa/inngest-functions.ts),
 * no agregado por workspace.
 *
 * `sendPublishedEmail` recibe el EMAIL de quien aprobó (`approval.approvedBy`
 * en src/approval/store.ts — así se guarda desde src/approval/routes.ts,
 * `session.email`), nunca su `userId` real de Better Auth. Bug real
 * encontrado en auditoría: el único caller (gtm_publish_version, ver
 * src/mcp/tools/gtm.tools.ts) pasaba ese email directo como si fuera
 * `notificationPreferences.userId` (su primary key real, generado por Better
 * Auth) — la consulta nunca encontraba fila, así que el aviso de "publicado"
 * quedaba omitido en SILENCIO en todo despliegue real (el log de "sin
 * preferencias" existe, pero nadie lo mira). Resuelto acá con una vuelta
 * extra por `user.email` — así el caller no necesita saber esta diferencia.
 */
import { and, eq, inArray } from 'drizzle-orm';
import { db } from '../db/client.js';
import { gtmProperties, member, notificationPreferences, propertyAccess, publishHistory, user } from '../db/schema.js';
import { childLogger } from '../lib/logger.js';
import { getEmailGateway } from './resend-gateway.js';
import type { EmailGateway } from './email-gateway.js';
import { ApprovalReadyEmail, type QASummary } from './templates/approval-ready-email.js';
import { PublishedEmail } from './templates/published-email.js';
import { RollbackEmail, type RollbackEvent } from './templates/rollback-email.js';
import { Ga4AlertEmail, GA4_ALERT_SEVERITY_LABEL, type Ga4AlertSeverity } from './templates/ga4-alert-email.js';
import { ValidationFailedEmail } from './templates/validation-failed-email.js';

export type { QASummary, RollbackEvent, Ga4AlertSeverity };

const log = childLogger('notifications.service');

// URLs de las pantallas — se resuelven contra el mismo origen que sirve
// ui/ (ver ENVIRONMENT.md). No hay guard rails de formato acá a propósito:
// si APP_BASE_URL no está configurada, el email sale con un link relativo.
function panelUrl(path: string): string {
  const base = process.env.APP_BASE_URL ?? '';
  return `${base}${path}`;
}

async function propertyAliasForWorkspace(workspaceId: string): Promise<string> {
  const [row] = await db.select().from(gtmProperties).where(eq(gtmProperties.activeWorkspaceId, workspaceId));
  return row?.alias ?? workspaceId;
}

async function propertyAliasForVersion(containerVersionId: string): Promise<string> {
  const [row] = await db.select().from(publishHistory).where(eq(publishHistory.containerVersionId, containerVersionId));
  return row?.propertyAlias ?? containerVersionId;
}

async function userIdForEmail(email: string): Promise<string | null> {
  const [row] = await db.select({ id: user.id }).from(user).where(eq(user.email, email));
  return row?.id ?? null;
}

/** `secondaryEmail` (pedido explícito) recibe siempre lo mismo que `email` — nunca solo si el primero rebota, ver el comentario de la columna en db/schema.ts. */
function recipientsOf(prefs: { email: string; secondaryEmail: string | null }): string | string[] {
  return prefs.secondaryEmail ? [prefs.email, prefs.secondaryEmail] : prefs.email;
}

export async function sendApprovalReadyEmail(
  userId: string,
  workspaceId: string,
  summary: QASummary,
  gateway: EmailGateway = getEmailGateway()
): Promise<void> {
  const [prefs] = await db.select().from(notificationPreferences).where(eq(notificationPreferences.userId, userId));
  if (!prefs || !prefs.notifyApprovalReady) {
    log.info({ userId, workspaceId }, 'aviso de aprobación omitido (sin preferencias o desactivado)');
    return;
  }

  const propertyAlias = await propertyAliasForWorkspace(workspaceId);
  await gateway.sendEmail({
    to: recipientsOf(prefs),
    subject: `[cambios listos] ${propertyAlias}`,
    react: ApprovalReadyEmail({
      propertyAlias,
      summary,
      approvalPanelUrl: panelUrl(`/properties/${propertyAlias}/approval`),
    }),
  });
}

export async function sendPublishedEmail(
  approvedByEmail: string,
  containerVersionId: string,
  gateway: EmailGateway = getEmailGateway()
): Promise<void> {
  const userId = await userIdForEmail(approvedByEmail);
  if (!userId) {
    log.warn(
      { approvedByEmail, containerVersionId },
      'aviso de publicación omitido (no se encontró un usuario con ese email)'
    );
    return;
  }
  const [prefs] = await db.select().from(notificationPreferences).where(eq(notificationPreferences.userId, userId));
  if (!prefs || !prefs.notifyPublished) {
    log.info({ userId, containerVersionId }, 'aviso de publicación omitido (sin preferencias o desactivado)');
    return;
  }

  const propertyAlias = await propertyAliasForVersion(containerVersionId);
  await gateway.sendEmail({
    to: recipientsOf(prefs),
    subject: `[publicado] ${propertyAlias}`,
    react: PublishedEmail({ propertyAlias, containerVersionId, publishedAt: new Date() }),
  });
}

/**
 * Monitoreo GA4, Fase 4 — a diferencia de las demás funciones de este
 * archivo, NUNCA valida ACL ni consulta preferencias acá adentro: el caller
 * (`ga4/alerts.ts`) ya resolvió la lista de destinatarios con acceso real al
 * alias (viewer+ ∪ org owners/admins, D11) y ya filtró por
 * `notifyGa4Alerts` — esta función solo envía. Mismo criterio ya corregido
 * en la 4ª auditoría del plan: la validación de acceso vive en la capa que
 * llama al servicio, nunca dentro de `service.ts`.
 */
export async function sendGa4AlertEmail(
  recipients: string | string[],
  details: { propertyAlias: string; eventName: string; severity: Ga4AlertSeverity },
  gateway: EmailGateway = getEmailGateway()
): Promise<void> {
  if (Array.isArray(recipients) && recipients.length === 0) {
    log.info({ propertyAlias: details.propertyAlias, eventName: details.eventName }, 'alerta GA4 omitida (sin destinatarios)');
    return;
  }
  await gateway.sendEmail({
    to: recipients,
    subject: `[monitoreo] ${details.propertyAlias}: ${GA4_ALERT_SEVERITY_LABEL[details.severity]}`,
    react: Ga4AlertEmail({
      propertyAlias: details.propertyAlias,
      eventName: details.eventName,
      severity: details.severity,
      monitoringUrl: panelUrl(`/monitoring?properties=${details.propertyAlias}`),
    }),
  });
}

/**
 * Un evento publicado dejó de funcionar en la validación en vivo del Catálogo.
 * Los destinatarios ya vienen filtrados por acceso y por la preferencia
 * `notifyValidationFailures` (`catalog/validation/notify.ts`).
 */
export async function sendValidationFailedEmail(
  recipients: string[],
  details: { propertyAlias: string; eventName: string; catalogEventId: string; reason: string },
  gateway: EmailGateway = getEmailGateway()
): Promise<void> {
  if (recipients.length === 0) {
    log.info({ propertyAlias: details.propertyAlias, eventName: details.eventName }, 'aviso de validación omitido (sin destinatarios)');
    return;
  }
  const query = new URLSearchParams({ properties: details.propertyAlias, event: details.catalogEventId });
  await gateway.sendEmail({
    to: recipients,
    subject: `[catálogo] ${details.propertyAlias}: el evento ${details.eventName} falló`,
    react: ValidationFailedEmail({
      propertyAlias: details.propertyAlias,
      eventName: details.eventName,
      reason: details.reason,
      catalogUrl: panelUrl(`/catalog?${query.toString()}`),
    }),
  });
}

/** Nunca es opcional (ver ARCHITECTURE.md 17.4) — no consulta preferencias.
 *
 *  La audiencia SÍ se acota por acceso: `property_access` sobre el alias más
 *  los owners/admins de la organización dueña (`gtm_properties.organization_id`),
 *  y de ahí se toman los emails de sus preferencias. Antes se leían **todas**
 *  las filas de `notification_preferences` del sistema, así que cada rollback
 *  avisaba a usuarios de otras organizaciones (con alias, versión y quién lo
 *  ejecutó) — hallazgo real de auditoría, 2026-09-18. Mismo criterio de
 *  audiencia que `ga4/alerts.ts`; la diferencia es que acá no se filtra por la
 *  bandera de preferencia, porque el aviso de rollback no es opcional. */
export async function sendRollbackEmail(
  propertyAlias: string,
  rollbackDetails: RollbackEvent,
  gateway: EmailGateway = getEmailGateway()
): Promise<void> {
  const [property] = await db.select().from(gtmProperties).where(eq(gtmProperties.alias, propertyAlias));
  const [viewerRows, orgAdminRows] = await Promise.all([
    db
      .select({ userId: propertyAccess.userId })
      .from(propertyAccess)
      .where(eq(propertyAccess.propertyAlias, propertyAlias)),
    property?.organizationId
      ? db
          .select({ userId: member.userId })
          .from(member)
          .where(and(eq(member.organizationId, property.organizationId), inArray(member.role, ['owner', 'admin'])))
      : Promise.resolve([] as Array<{ userId: string }>),
  ]);
  const userIds = [...new Set([...viewerRows.map((row) => row.userId), ...orgAdminRows.map((row) => row.userId)])];
  const recipients =
    userIds.length > 0
      ? await db.select().from(notificationPreferences).where(inArray(notificationPreferences.userId, userIds))
      : [];
  const to = recipients.flatMap((r) => recipientsOf(r));
  if (to.length === 0) {
    log.warn({ propertyAlias }, 'rollback ejecutado pero no hay ningún destinatario con acceso a la propiedad');
    return;
  }

  await gateway.sendEmail({
    to,
    subject: `[versión revertida] ${propertyAlias}`,
    react: RollbackEmail({
      propertyAlias,
      rollbackDetails,
      historyUrl: panelUrl(`/properties/${propertyAlias}/history`),
    }),
  });
}
