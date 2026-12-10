/**
 * Contexto completo del tag: el tag
 * es la unidad de vista y de QA; lo que lo compone (parámetros, variables que
 * dan valor a esos parámetros, triggers que lo disparan) va DENTRO, no como
 * un desglose anidado de tarjetas.
 *
 * Las relaciones salen del `raw` de GTM que ya trae WorkspaceDiff — no hay
 * API nueva:
 * - tag → triggers: `raw.firingTriggerId` (IDs reales de GTM, por `entityId`).
 * - tag → parámetros: `raw.parameter` (entradas con clave y valor string,
 *   aplanando listas de GTM). Un valor `{{...}}` es un template y referencia
 *   una variable; un valor plano es un literal.
 * - tag → variables: templates `{{nombre}}` del raw (escaneo recursivo),
 *   comparando con y sin el prefijo `[Agent] ` (el raw original lo trae; los
 *   nombres visibles del diff vienen despojados en src/approval/diff.ts).
 *
 * Para Pendientes, cada PendingItem se resuelve contra el workspace del
 * mismo diff por `entityId` (el ID real de GTM en ambos lados) — si el
 * entity ya no está en el workspace (borrado), la fila va a `unattached`.
 *
 * La unidad de trabajo del QA viva en el chat se declara explícitamente
 * (plan §10); esto es el soporte visual y de coherencia del estado.
 */
import type { GtmEntity, PendingItem, WorkspaceDiff } from './types';
import type { ApprovalTab } from './publish-outcome';
import { entityKey } from './entity-type';

export interface ApprovalGroupRow {
  entity: GtmEntity;
  pendingItem?: PendingItem;
  /** Solo en la vista fusionada "Todos" — ver `TagContext.propertyAlias`. */
  propertyAlias?: string;
  /** Solo cuando el chip "Todos" de Aprobación fusiona los 3 buckets en una tabla — de cuál viene esta fila, para el badge de Estado por fila. */
  bucket?: ApprovalTab;
}

/** Un parámetro plano del tag. `kind === 'template'` si su valor referencia una variable GTM. */
export interface ContextParameter {
  key: string;
  value: string;
  kind: 'literal' | 'template';
  /** Nombre (normalizado) de la variable referenciada por un template. */
  variableId?: string;
}

/** El contexto completo de un tag: el tag + lo que lo compone, dentro de la misma tarjeta. */
export interface TagContext {
  tag: ApprovalGroupRow;
  triggers: ApprovalGroupRow[];
  parameters: ContextParameter[];
  variables: ApprovalGroupRow[];
  /** Solo presente en la vista fusionada "Todos" (ver active-property-switcher.tsx) — de qué propiedad es esta fila. `undefined` en la vista normal de una sola propiedad (no se muestra ninguna etiqueta). */
  propertyAlias?: string;
  /** Solo cuando el chip "Todos" de Aprobación fusiona Agregados/Modificados/Eliminados en una tabla — ver `ApprovalGroupRow.bucket`. */
  bucket?: ApprovalTab;
}

export interface TagContexts {
  contexts: TagContext[];
  /** Filas sin tag que las aloje: triggers/variables no referenciados por ninguna cabecera del bucket. */
  unattached: ApprovalGroupRow[];
}

/** Marca cada context/fila suelta con su propiedad — usado solo por la vista fusionada "Todos" (approval-panel.tsx/pending-panel.tsx) para poder mostrar de qué propiedad es cada fila y evitar colisión de key entre IDs de contenedores GTM distintos. */
export function taggedWithProperty(data: TagContexts, propertyAlias: string): TagContexts {
  return {
    contexts: data.contexts.map((context) => ({ ...context, propertyAlias })),
    unattached: data.unattached.map((row) => ({ ...row, propertyAlias })),
  };
}

const AGENT_PREFIX = '[Agent] ';
const VARIABLE_TEMPLATE = /^\{\{([^}]+)\}\}$/;

/** Exportada para resolver el dueño real de una pieza "huérfana" fuera de su bucket — ver approval-panel.tsx. */
export function stripAgentPrefix(name: string): string {
  return name.startsWith(AGENT_PREFIX) ? name.slice(AGENT_PREFIX.length) : name;
}

/** Los IDs de triggers que disparan el tag (GTM `Schema$Tag.firingTriggerId`). */
export function firingTriggerIds(raw: unknown): string[] {
  const ids: unknown = (raw as { firingTriggerId?: unknown } | undefined)?.firingTriggerId;
  return Array.isArray(ids) ? (ids as string[]) : [];
}

/** Escaneo recursivo de templates `{{...}}` en el raw del tag (strings de GTM). */
export function variableReferences(raw: unknown): string[] {
  const refs: string[] = [];
  const scan = (value: unknown): void => {
    if (typeof value === 'string') {
      for (const match of value.matchAll(/\{\{([^}]+)\}\}/g)) {
        refs.push(stripAgentPrefix(match[1].trim()));
      }
      return;
    }
    if (Array.isArray(value)) {
      for (const item of value) scan(item);
      return;
    }
    if (value !== null && typeof value === 'object') {
      for (const child of Object.values(value)) scan(child);
    }
  };
  scan(raw);
  return refs;
}

/**
 * Qué triggers/variables referenciaba un tag en `live` (publicado) que ya no
 * referencia en `workspace` (actual) — se quitó la referencia sin borrar la
 * pieza en sí. Usado por approval-panel.tsx para avisar "Se quitó del tag".
 */
export function findRemovedReferences(
  liveRaw: unknown,
  workspaceRaw: unknown
): { triggerIds: string[]; variableNames: string[] } {
  const workspaceTriggerIds = new Set(firingTriggerIds(workspaceRaw));
  const triggerIds = firingTriggerIds(liveRaw).filter((id) => !workspaceTriggerIds.has(id));
  const workspaceVariableNames = new Set(variableReferences(workspaceRaw));
  const variableNames = variableReferences(liveRaw).filter((name) => !workspaceVariableNames.has(name));
  return { triggerIds, variableNames };
}

/**
 * Parámetros planos del tag en el orden del `raw.parameter`, aplanando listas
 * de GTM. Solo entradas con `key` + `value` string; los valores `{{...}}` se
 * marcan como template con el nombre de la variable referenciada.
 */
function contextParameters(raw: unknown): ContextParameter[] {
  const params: ContextParameter[] = [];
  const visit = (entries: unknown): void => {
    if (!Array.isArray(entries)) return;
    for (const entry of entries) {
      if (entry === null || typeof entry !== 'object') continue;
      const record = entry as { key?: unknown; value?: unknown; list?: unknown };
      if (Array.isArray(record.list)) {
        visit(record.list);
        continue;
      }
      if (typeof record.key === 'string' && typeof record.value === 'string') {
        const match = record.value.trim().match(VARIABLE_TEMPLATE);
        params.push({
          key: record.key,
          value: record.value,
          kind: match ? 'template' : 'literal',
          variableId: match ? stripAgentPrefix(match[1].trim()) : undefined,
        });
      }
    }
  };
  visit((raw as { parameter?: unknown } | undefined)?.parameter);
  return params;
}

/**
 * A quién pertenece de verdad una pieza "huérfana" de un bucket — busca en
 * TODO el workspace, no solo en el bucket donde apareció (Agregados/
 * Modificados/Eliminados diffean tags/triggers/variables por separado,
 * lib/entity-diff.ts). Si tiene dueño, no se muestra suelta en ningún lado
 * (QA es siempre por tag completo — su destino viaja con el tag). `null`
 * solo si de verdad ningún tag del workspace la referencia (huérfana real).
 */
export function resolveOrphanOwner(row: ApprovalGroupRow, workspaceTags: GtmEntity[]): GtmEntity | null {
  if (row.entity.entityType === 'trigger') {
    return workspaceTags.find((tag) => firingTriggerIds(tag.raw).includes(row.entity.entityId)) ?? null;
  }
  if (row.entity.entityType === 'variable') {
    const name = stripAgentPrefix(row.entity.name);
    return workspaceTags.find((tag) => variableReferences(tag.raw).includes(name)) ?? null;
  }
  return null;
}

export interface OrphanEntry {
  row: ApprovalGroupRow;
  detail: string;
}

/**
 * Fila por cada trigger/variable que un tag de este bucket referenciaba en
 * `live` y ya no referencia en `workspace` — se quitó la referencia sin
 * borrar la pieza. Solo aplica a tags con contraparte en `live` (Modificados);
 * sin resolución real de la pieza en el workspace, se descarta la entrada.
 */
export function removedReferenceRows(contexts: TagContext[], diff: WorkspaceDiff): OrphanEntry[] {
  const rows: OrphanEntry[] = [];
  for (const context of contexts) {
    const liveTag = diff.live.tags.find((tag) => tag.entityId === context.tag.entity.entityId);
    if (!liveTag) continue;
    const tagName = stripAgentPrefix(context.tag.entity.name);
    const { triggerIds, variableNames } = findRemovedReferences(liveTag.raw, context.tag.entity.raw);

    for (const triggerId of triggerIds) {
      const entity = diff.workspace.triggers.find((t) => t.entityId === triggerId);
      if (entity) rows.push({ row: { entity, propertyAlias: context.propertyAlias }, detail: `Se quitó del tag "${tagName}"` });
    }
    for (const name of variableNames) {
      const entity = diff.workspace.variables.find((v) => stripAgentPrefix(v.name) === name);
      if (entity) rows.push({ row: { entity, propertyAlias: context.propertyAlias }, detail: `Se quitó del tag "${tagName}"` });
    }
  }
  return rows;
}

/**
 * Todas las filas de "Otros cambios en este lote" para un bucket: huérfanas
 * reales + referencias quitadas de un tag — una pieza con dueño intacto
 * nunca aparece acá. Fuente única para approval-panel.tsx (render) y
 * publish-confirm-dialog.tsx (qué se va a publicar), así nunca se contradicen.
 */
export function visibleOtherChanges(data: TagContexts, diff: WorkspaceDiff): OrphanEntry[] {
  const trueOrphans: OrphanEntry[] = data.unattached
    .filter((row) => resolveOrphanOwner(row, diff.workspace.tags) === null)
    .map((row) => ({ row, detail: 'Ningún tag lo usa ahora mismo' }));
  return [...trueOrphans, ...removedReferenceRows(data.contexts, diff)];
}

export function buildTagContexts(rows: ApprovalGroupRow[]): TagContexts {
  const heads = rows.filter((row) => row.entity.entityType === 'tag');
  const candidates = rows.filter((row) => row.entity.entityType !== 'tag');
  const variableRows = candidates.filter((row) => row.entity.entityType === 'variable');

  const contexts: TagContext[] = heads.map((tag) => {
    const triggerIds = firingTriggerIds(tag.entity.raw);
    const refs = variableReferences(tag.entity.raw);

    // Triggers en el orden del `firingTriggerId` del raw (estable y
    // determinístico — nunca el orden en el que llegaron las filas).
    const seenTriggers = new Set<string>();
    const triggers: ApprovalGroupRow[] = [];
    for (const id of triggerIds) {
      const row = candidates.find(
        (candidate) => candidate.entity.entityType === 'trigger' && candidate.entity.entityId === id
      );
      if (row && !seenTriggers.has(row.entity.entityId)) {
        seenTriggers.add(row.entity.entityId);
        triggers.push(row);
      }
    }

    // Variables en orden de aparición de su primera referencia en el raw.
    const seenVariables = new Set<string>();
    const variables: ApprovalGroupRow[] = [];
    for (const ref of refs) {
      const row = variableRows.find(
        (candidate) => stripAgentPrefix(candidate.entity.name) === ref && !seenVariables.has(candidate.entity.entityId)
      );
      if (row) {
        seenVariables.add(row.entity.entityId);
        variables.push(row);
      }
    }

    return { tag, triggers, parameters: contextParameters(tag.entity.raw), variables };
  });

  // Un trigger/variable compartido por 2 tags queda dentro de AMBOS contextos;
  // solo lo que ninguna cabecera referencia cierra como huérfano.
  // Por tipo y número: una variable capturada no debe esconder un trigger con el mismo número.
  const capturedKeys = new Set(
    contexts.flatMap((context) => [...context.triggers, ...context.variables].map((row) => entityKey(row.entity)))
  );
  const unattached = candidates.filter((row) => !capturedKeys.has(entityKey(row.entity)));

  return { contexts, unattached };
}
