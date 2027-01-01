/** Código que GTM no revisa al compilar. */
import { groupedTriggerIds, references } from '../catalog/config-fingerprint.js';
import type { WorkspaceEntities } from './workspace-snapshot.js';

export interface NotCompiled {
  tags: string[];
  variables: string[];
}

/** GTM solo compila lo que usa un tag con trigger: el código de lo demás pasa la revisión aunque no sea válido. */
export function notCompiled({
  tags,
  triggers,
  variables,
}: Pick<WorkspaceEntities, 'tags' | 'triggers' | 'variables'>): NotCompiled {
  const compiled = new Set(tags.filter((tag) => (tag.firingTriggerId ?? []).length > 0));
  // Recorrer un Set alcanza también lo que se le agrega durante el recorrido.
  for (const tag of compiled) {
    for (const { tagName } of [...(tag.setupTag ?? []), ...(tag.teardownTag ?? [])]) {
      const other = tags.find((item) => item.name === tagName);
      if (other) compiled.add(other);
    }
  }
  const used = new Set(
    [...compiled].flatMap((tag) => [...(tag.firingTriggerId ?? []), ...(tag.blockingTriggerId ?? [])])
  );
  for (const id of used)
    for (const member of groupedTriggerIds(triggers.find((trigger) => trigger.triggerId === id))) used.add(member);
  const names = new Set(references([[...compiled], triggers.filter((trigger) => used.has(trigger.triggerId ?? ''))]));
  for (const name of names)
    for (const other of references(variables.find((variable) => variable.name === name))) names.add(other);
  return {
    tags: tags.filter((tag) => tag.type === 'html' && !compiled.has(tag)).map((tag) => tag.name ?? ''),
    variables: variables
      .filter((variable) => variable.type === 'jsm' && !names.has(variable.name ?? ''))
      .map((variable) => variable.name ?? ''),
  };
}
