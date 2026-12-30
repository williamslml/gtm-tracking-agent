/**
 * Huella de la configuración de un evento publicado: su tag y su
 * trigger tal como quedaron en la versión publicada. Cambia solo si se
 * editó alguno de los dos, así que distingue «se publicó la corrección de
 * ESTE evento» de «se publicó otra cosa en la misma propiedad» (la fecha de
 * publicación del catálogo cambia en cualquier publicación).
 *
 * Se calcula en `catalog/query.ts` a partir de la versión de GTM. Se usa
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
      priority: tag.priority,
      scheduleStartMs: tag.scheduleStartMs,
      scheduleEndMs: tag.scheduleEndMs,
      liveOnly: tag.liveOnly,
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
          waitForTagsTimeout: trigger.waitForTagsTimeout,
          eventName: trigger.eventName,
          interval: trigger.interval,
          intervalSeconds: trigger.intervalSeconds,
          limit: trigger.limit,
          maxTimerLengthSeconds: trigger.maxTimerLengthSeconds,
          selector: trigger.selector,
          visibilitySelector: trigger.visibilitySelector,
          visiblePercentageMin: trigger.visiblePercentageMin,
          visiblePercentageMax: trigger.visiblePercentageMax,
          continuousTimeMinMilliseconds: trigger.continuousTimeMinMilliseconds,
          totalTimeMinMilliseconds: trigger.totalTimeMinMilliseconds,
          horizontalScrollPercentageList: trigger.horizontalScrollPercentageList,
          verticalScrollPercentageList: trigger.verticalScrollPercentageList,
        }
      : null,
  });
}

export interface ContainerContent {
  tag?: tagmanager_v2.Schema$Tag[];
  trigger?: tagmanager_v2.Schema$Trigger[];
  variable?: tagmanager_v2.Schema$Variable[];
  customTemplate?: tagmanager_v2.Schema$CustomTemplate[];
}

/** Variables que usa un valor. Dentro del JSON el nombre puede llevar comillas o barras escapadas. */
export const references = (value: unknown): string[] =>
  [...JSON.stringify(value ?? null).matchAll(/\{\{([^{}]+)\}\}/g)].map(
    (match) => JSON.parse(`"${match[1]!}"`) as string
  );

/** Triggers que agrupa otro trigger. */
export const groupedTriggerIds = (trigger: tagmanager_v2.Schema$Trigger | undefined): string[] => {
  const walk = (parameters: tagmanager_v2.Schema$Parameter[] | undefined): string[] =>
    (parameters ?? []).flatMap((item) => [
      ...(/^trigger_?reference$/i.test(item.type ?? '') && item.value ? [item.value] : []),
      ...walk(item.list),
      ...walk(item.map),
    ]);
  return walk(trigger?.parameter);
};

/** Código de la plantilla que usa un tag o una variable `cvt_…`. */
function templateCode(content: ContainerContent, type: string | null | undefined): string | null | undefined {
  if (!type?.startsWith('cvt_')) return undefined;
  const template = content.customTemplate?.find(
    (item) => type === `cvt_${item.galleryReference?.galleryTemplateId}` || type.endsWith(`_${item.templateId}`)
  );
  return template?.templateData?.replace(/\r\n/g, '\n').trim() ?? null;
}

/**
 * Todo lo que decide cómo funciona un tag: su configuración, su plantilla, sus
 * triggers y las variables que usa, también a través de otras. Si algo cambia, el QA anterior ya no vale.
 */
export function testedFingerprint(content: ContainerContent, tagId: string): string | null {
  const tag = content.tag?.find((item) => item.tagId === tagId);
  if (!tag) return null;
  const ids = [...(tag.firingTriggerId ?? []), ...(tag.blockingTriggerId ?? [])];
  const triggers: Array<tagmanager_v2.Schema$Trigger | undefined> = [];
  // Un grupo depende también de los triggers que reúne: `ids` crece mientras se recorre.
  for (const id of ids) {
    const trigger = content.trigger?.find((item) => item.triggerId === id);
    triggers.push(trigger);
    ids.push(...new Set(groupedTriggerIds(trigger).filter((member) => !ids.includes(member))));
  }
  const byName = new Map((content.variable ?? []).map((item) => [item.name, item]));
  const used = new Map<string, unknown>();
  const sequence = [...(tag.setupTag ?? []), ...(tag.teardownTag ?? [])].map(
    ({ tagName }) => content.tag?.find((item) => item.name === tagName) ?? null
  );
  const queue = references([tag, triggers, sequence]);
  for (let name = queue.pop(); name !== undefined; name = queue.pop()) {
    const variable = byName.get(name);
    if (!variable || used.has(name)) continue;
    const config = {
      type: variable.type,
      parameter: variable.parameter,
      formatValue: variable.formatValue,
      template: templateCode(content, variable.type),
    };
    used.set(name, config);
    queue.push(...references(config));
  }
  return hash({
    tag: eventConfigFingerprint(tag, undefined),
    triggers: triggers.map((trigger, i) => [ids[i], trigger ? eventConfigFingerprint({}, trigger) : null]),
    variables: Object.fromEntries(used),
    template: templateCode(content, tag.type),
    // Los tags que corren antes o después también deciden si este dispara.
    sequence:
      sequence.length > 0
        ? sequence.map(
            (other) =>
              other && { config: eventConfigFingerprint(other, undefined), template: templateCode(content, other.type) }
          )
        : undefined,
  });
}
