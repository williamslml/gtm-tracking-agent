/**
 * Huella de la configuración de un evento publicado: su etiqueta y su
 * activador tal como quedaron en la versión publicada. Cambia solo si se
 * editó alguno de los dos, así que distingue «se publicó la corrección de
 * ESTE evento» de «se publicó otra cosa en la misma propiedad» (la fecha de
 * publicación del catálogo cambia en cualquier publicación).
 *
 * Se calcula en `catalog/reconcile.ts` a partir de la versión de GTM. Se usa
 * un hash propio en vez del `fingerprint` de GTM para no depender de que el
 * camino (API o Stape) lo devuelva, y para ignorar datos que no son
 * configuración (fechas, ids de workspace, huellas de GTM).
 */
import { createHash } from 'node:crypto';
import type { tagmanager_v2 } from 'googleapis';

/** JSON con las claves ordenadas: el mismo contenido da siempre el mismo texto. */
function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined && item !== null)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${stableStringify(item)}`).join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

function hash(value: unknown): string {
  return createHash('sha256').update(stableStringify(value)).digest('hex');
}

export function eventConfigFingerprint(
  tag: tagmanager_v2.Schema$Tag,
  trigger: tagmanager_v2.Schema$Trigger | undefined
): string {
  return hash({
    tag: {
      type: tag.type,
      parameter: tag.parameter,
      firingTriggerId: tag.firingTriggerId,
      blockingTriggerId: tag.blockingTriggerId,
      setupTag: tag.setupTag,
      teardownTag: tag.teardownTag,
      consentSettings: tag.consentSettings,
      tagFiringOption: tag.tagFiringOption,
    },
    trigger: trigger
      ? {
          type: trigger.type,
          filter: trigger.filter,
          customEventFilter: trigger.customEventFilter,
          autoEventFilter: trigger.autoEventFilter,
          parameter: trigger.parameter,
          waitForTags: trigger.waitForTags,
          checkValidation: trigger.checkValidation,
        }
      : null,
  });
}

/**
 * Para filas publicadas antes de guardar la huella: lo que el catálogo sí
 * tiene de la etiqueta y el activador (sin las descripciones, que se editan
 * a mano y no son configuración).
 */
export function fallbackFingerprint(row: {
  tagName: string;
  tagType: string | null;
  triggerName: string;
  triggerType: string | null;
  triggerCondition: string;
  triggerConditionDetail: string | null;
  parameters: unknown;
}): string {
  const parameters = Array.isArray(row.parameters)
    ? row.parameters.map((parameter) =>
        Object.fromEntries(Object.entries((parameter ?? {}) as Record<string, unknown>).filter(([key]) => key !== 'description'))
      )
    : [];
  return hash({
    tagName: row.tagName,
    tagType: row.tagType,
    triggerName: row.triggerName,
    triggerType: row.triggerType,
    triggerCondition: row.triggerCondition,
    triggerConditionDetail: row.triggerConditionDetail,
    parameters,
  });
}

type FingerprintRow = Parameters<typeof fallbackFingerprint>[0] & { configFingerprint: string | null };

/**
 * Línea base que se guarda al abrir «Corregir». Lleva el tipo de huella para
 * comparar después con la misma: una fila vieja (sin huella de la versión)
 * que se vuelve a publicar SIN cambios no debe contar como corregida solo
 * porque ahora sí trae la huella completa.
 */
export function correctionBaselineFor(row: FingerprintRow): string {
  return row.configFingerprint ? `cfg:${row.configFingerprint}` : `cat:${fallbackFingerprint(row)}`;
}

/** ¿La publicación vigente cambió la etiqueta o el activador respecto de la línea base? */
export function isCorrectionPublished(row: FingerprintRow, baseline: string | null): boolean {
  if (!baseline) return false;
  if (baseline.startsWith('cfg:')) {
    return row.configFingerprint !== null && row.configFingerprint !== baseline.slice(4);
  }
  return fallbackFingerprint(row) !== baseline.slice(4);
}
