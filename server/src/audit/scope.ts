/** Alcance de la auditoría: qué parte de un contenedor sostiene a los eventos elegidos. */
import type { tagmanager_v2 } from 'googleapis';
import { groupedTriggerIds, references } from '../catalog/config-fingerprint.js';
import { stripAgentPrefix } from '../gtm/attribution.js';
import { basesFor, eventNamesOf, type Finding } from './rules.js';

type Version = tagmanager_v2.Schema$ContainerVersion;
export type AuditScope = 'monitored' | 'all';

/** Los tags de esos eventos, los que los acompañan, sus triggers y sus variables. */
export function partOf(version: Version, eventNames: ReadonlySet<string>): Version {
  const tags = new Set(
    (version.tag ?? []).filter((tag) => {
      const events = eventNamesOf(tag);
      return events.length > 0
        ? events.some((name) => eventNames.has(name))
        : eventNames.has(stripAgentPrefix(tag.name ?? ''));
    })
  );
  for (const tag of basesFor(version, [...tags])) tags.add(tag);
  // Los conjuntos crecen mientras se recorren: un tag puede llamar a otro, y un grupo, a otros triggers.
  for (const tag of tags) {
    for (const { tagName } of [...(tag.setupTag ?? []), ...(tag.teardownTag ?? [])]) {
      const other = version.tag?.find((item) => item.name === tagName);
      if (other) tags.add(other);
    }
  }
  const triggerIds = new Set(
    [...tags].flatMap((tag) => [...(tag.firingTriggerId ?? []), ...(tag.blockingTriggerId ?? [])])
  );
  const triggers: tagmanager_v2.Schema$Trigger[] = [];
  for (const id of triggerIds) {
    const trigger = version.trigger?.find((item) => item.triggerId === id);
    if (!trigger) continue;
    triggers.push(trigger);
    for (const member of groupedTriggerIds(trigger)) triggerIds.add(member);
  }
  const variables: tagmanager_v2.Schema$Variable[] = [];
  const names = new Set(references([[...tags], triggers]));
  for (const name of names) {
    const variable = version.variable?.find((item) => item.name === name);
    if (!variable) continue;
    variables.push(variable);
    for (const used of references(variable)) names.add(used);
  }
  return { ...version, tag: [...tags], trigger: triggers, variable: variables };
}

/** Dice si un hallazgo toca alguna de esas partes. Lo que afecta a todo el contenedor siempre cuenta. */
export function findingsWithin(
  parts: readonly Version[],
  eventNames: ReadonlySet<string>
): (finding: Finding) => boolean {
  const tagIds = new Set(parts.flatMap((part) => part.tag ?? []).map((tag) => tag.tagId));
  const triggerIds = new Set(parts.flatMap((part) => part.trigger ?? []).map((trigger) => trigger.triggerId));
  const variableIds = new Set(parts.flatMap((part) => part.variable ?? []).map((variable) => variable.variableId));
  return ({ entity, tagIds: shared }) => {
    if (shared) return shared.some((id) => tagIds.has(id));
    if (entity.kind === 'contenedor') return true;
    if (entity.kind === 'evento') return eventNames.has(entity.name);
    return { tag: tagIds, trigger: triggerIds, variable: variableIds }[entity.kind].has(entity.id ?? undefined);
  };
}
