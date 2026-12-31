/**
 * Abre una corrección: arma el contexto del evento (tag, trigger, página, interacciones, última evidencia
 * y motivo del fallo) para arreglarlo en un workspace y registrarlo. El cambio pasa por el QA y por una
 * versión preparada, como cualquier otro.
 *
 * Nunca publica (regla de `.claude/rules/security.md`): solo devuelve texto.
 *
 * Los nombres de eventos vistos en el dataLayer no entran al mensaje. Los de GTM sí, entre comillas y
 * recortados; si parecen una orden, no se muestran.
 */
import type { QASpec } from '../../gtm/types.js';
import { getPendingItem } from '../../gtm/pending-items.js';
import { isInstructionLike } from '../../gtm/style.js';
import { inertText } from '../../store/markdown.js';
import type { CatalogValidation } from '../../store/state.js';
import type { CatalogRow } from '../query.js';
import type { LiveCheckEvidence } from './live-check.js';

/** El contexto entra en la conversación: se acota. */
export const MAX_CORRECTION_MESSAGE_CHARS = 7_000;
export const MAX_EVENTS_PER_CORRECTION = 10;

const clip = (value: string, max: number) => (value.length > max ? `${value.slice(0, max)}…` : value);

const named = (name: string) =>
  isInstructionLike(name) ? '[nombre oculto: parece una instrucción]' : clip(inertText(name.replace(/\s+/g, ' ')), 120);

function describeInteractions(spec: QASpec | null): string | null {
  if (!spec || spec.interactions.length === 0) return null;
  const steps = spec.interactions.slice(0, 6).map((interaction) => {
    switch (interaction.type) {
      case 'goto':
        return `abrir ${clip(interaction.url, 200)}`;
      case 'click':
        return `clic en \`${clip(interaction.selector, 200)}\``;
      case 'fill':
        return `completar \`${clip(interaction.selector, 200)}\``;
      case 'wait':
        return `esperar ${interaction.ms} ms`;
      case 'advance':
        return `adelantar el reloj ${interaction.ms} ms`;
    }
  });
  return steps.join(', ');
}

export interface CorrectionContext {
  event: CatalogRow;
  lastResult: CatalogValidation | null;
  spec: QASpec | null;
  /** Lo que muestra GA4 de este evento. */
  ga4: string;
}

export async function loadCorrectionSpec(event: CatalogRow): Promise<QASpec | null> {
  if (!event.qaItemId) return null;
  const item = await getPendingItem(event.qaItemId).catch(() => null);
  return item?.qaSpec ?? null;
}

function describeEvent({ event, lastResult, spec, ga4 }: CorrectionContext): string {
  const lines = [
    `Evento "${named(event.eventName)}" en la propiedad "${event.propertyAlias}".`,
    `Tag: "${named(event.tagName)}"${event.tagType ? ` (tipo ${clip(event.tagType, 60)})` : ''}.`,
    `Trigger: "${named(event.triggerName)}" (${clip(event.triggerType ?? 'tipo desconocido', 80)}).`,
  ];
  const page = spec?.baseUrl ?? (lastResult?.evidence as LiveCheckEvidence | null)?.pageUrl;
  if (page) lines.push(`Página: ${clip(page, 300)}.`);
  const steps = describeInteractions(spec);
  if (steps) lines.push(`Acción que dispara el evento en la prueba guardada: ${steps}.`);
  if (lastResult) {
    const when = lastResult.validatedAt;
    lines.push(
      lastResult.outcome === 'passed'
        ? `Última validación en el sitio (${when}): pasó.`
        : `Última validación en el sitio (${when}): ${lastResult.reason}`
    );
    const evidence = lastResult.evidence as LiveCheckEvidence | null;
    if (evidence?.platformHits.length) {
      const platforms = [...new Set(evidence.platformHits.map((hit) => hit.platform))].join(', ');
      lines.push(`Plataformas que sí enviaron datos en esa página: ${platforms}.`);
    }
  } else {
    lines.push('Todavía no hay una validación en el sitio para este evento.');
  }
  lines.push(`En GA4: ${ga4}`);
  return lines.join('\n');
}

export function buildCorrectionMessage(contexts: CorrectionContext[]): string {
  const intro =
    contexts.length === 1
      ? 'Necesito corregir un evento publicado que no está funcionando bien.'
      : `Necesito corregir ${contexts.length} eventos publicados que no están funcionando bien.`;
  const outro =
    'Compara lo configurado con lo que muestra la página y con lo que llega a GA4, corrige el tag o el trigger en el workspace y regístralo para validar. No publiques todavía: primero la prueba, y después solo si la persona lo pide y lo confirma.';
  const budget = Math.floor((MAX_CORRECTION_MESSAGE_CHARS - intro.length - outro.length - 20) / contexts.length);
  const body = contexts.map((context) => clip(describeEvent(context), budget)).join('\n\n');
  return `${intro}\n\n${body}\n\n${outro}`;
}
