/**
 * «Corregir»: arma el primer mensaje del chat con todo el contexto del evento
 * (etiqueta, activador, página, interacciones, última evidencia y motivo del
 * fallo) para que el modelo lo arregle en un workspace y lo registre. El
 * cambio sigue el camino de siempre: Pendientes → validación → Aprobación.
 *
 * Nunca publica nada (regla de `.claude/rules/security.md`): esta ruta solo
 * marca el evento como «Pendiente» y devuelve texto. El modelo no tiene forma
 * de publicar; el mensaje además lo pide explícitamente.
 *
 * El texto que viene del sitio del cliente (nombres de eventos vistos en el
 * dataLayer) no entra al mensaje: podría contener instrucciones para el
 * modelo. Solo viajan datos propios (motivo, selectores de la prueba, URL).
 */
import type { QASpec } from '../../gtm/types.js';
import { getPendingItem } from '../../gtm/pending-items.js';
import { pendingItemIdFromEvidenceUrl, type LiveCheckEvidence } from './live-check.js';
import type { CatalogEventRow, ValidationResultRow } from './store.js';

/** El chat rechaza mensajes de más de 8000 caracteres: se deja margen. */
export const MAX_CORRECTION_MESSAGE_CHARS = 7_000;
/** Cuántos eventos se pueden corregir juntos en un mismo chat. */
export const MAX_EVENTS_PER_CORRECTION = 10;

const clip = (value: string, max: number) => (value.length > max ? `${value.slice(0, max)}…` : value);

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
    }
  });
  return steps.join(', ');
}

export interface CorrectionContext {
  event: CatalogEventRow;
  lastResult: ValidationResultRow | null;
  spec: QASpec | null;
}

export async function loadCorrectionSpec(event: CatalogEventRow): Promise<QASpec | null> {
  const pendingItemId = pendingItemIdFromEvidenceUrl(event.qaEvidenceUrl);
  if (!pendingItemId) return null;
  const item = await getPendingItem(pendingItemId).catch(() => null);
  return item?.qaSpec ?? null;
}

function describeEvent({ event, lastResult, spec }: CorrectionContext): string {
  const lines = [
    `Evento "${clip(event.eventName, 120)}" en la propiedad "${event.propertyAlias}".`,
    `Etiqueta: "${clip(event.tagName, 120)}"${event.tagType ? ` (tipo ${clip(event.tagType, 60)})` : ''}.`,
    `Activador: "${clip(event.triggerName, 120)}" (${clip(event.triggerCondition, 80)}).`,
  ];
  const page = spec?.baseUrl ?? (lastResult?.evidence as LiveCheckEvidence | null)?.pageUrl;
  if (page) lines.push(`Página: ${clip(page, 300)}.`);
  const steps = describeInteractions(spec);
  if (steps) lines.push(`Acción que dispara el evento en la prueba guardada: ${steps}.`);
  if (lastResult) {
    const when = lastResult.finishedAt.toISOString();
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
  return lines.join('\n');
}

export function buildCorrectionMessage(contexts: CorrectionContext[]): string {
  const intro =
    contexts.length === 1
      ? 'Necesito corregir un evento publicado que no está funcionando bien.'
      : `Necesito corregir ${contexts.length} eventos publicados que no están funcionando bien.`;
  const outro =
    'Revisa en la página qué cambió, corrige la etiqueta o el activador en el workspace y regístralo para validar. No publiques: la publicación la aprueba una persona.';
  const budget = Math.floor((MAX_CORRECTION_MESSAGE_CHARS - intro.length - outro.length - 20) / contexts.length);
  const body = contexts.map((context) => clip(describeEvent(context), budget)).join('\n\n');
  return `${intro}\n\n${body}\n\n${outro}`;
}
