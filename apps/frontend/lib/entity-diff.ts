/**
 * Deriva agregados/modificados/eliminados a partir de `live`/`workspace`
 * (src/approval/diff.ts) del lado del cliente — el `delta` de jsondiffpatch
 * es un diff estructurado de bajo nivel, no apto para mostrar tal cual en
 * el Panel de aprobación (REQUIREMENTS.md "④": "qué se agrega, qué se
 * modifica"), así que se recalcula la comparación por presencia/ausencia de
 * `entityId` sobre las listas completas que la respuesta ya trae.
 */
import type { ContainerState, GtmEntity } from './types';

export interface EntityDiff {
  added: GtmEntity[];
  modified: GtmEntity[];
  removed: GtmEntity[];
}

/**
 * Bug real encontrado y confirmado (2026-09-15, reportado por el usuario:
 * "PORQUE EN APROBACION ME SALE ESTO QUE YA TENGO PUBLICADO" — dos tags ya
 * publicados, sin ningún cambio real, aparecían como "Editado"). Causa:
 * `raw` de un tag/trigger/variable en `live` viene de
 * `containers.versions.get` (contenido embebido en una versión ya
 * publicada), mientras que en `workspace` viene de `workspaces.tags.list`
 * (contenido de un workspace en edición) — la API de GTM devuelve formas
 * ligeramente distintas para el mismo contenido: la copia de workspace
 * siempre trae `path`/`workspaceId`/`tagManagerUrl` apuntando a ESE
 * workspace, que la copia de una versión publicada nunca tiene. Confirmado
 * comparando en vivo el `raw` real de dos tags ya publicados y sin cambios:
 * las únicas claves distintas eran exactamente esas tres — nunca una
 * diferencia de configuración real. Como `computeEntityDiff` compara el
 * objeto completo, CUALQUIER tag/trigger/variable ya publicado se marcaba
 * como "Modificado" para siempre, incluso sin ningún cambio, en cualquier
 * propiedad. Se excluyen del contenido comparado — nunca de lo que se
 * muestra o se usa en otro lado (ej. `extractHtmlContent`, `isPausedTag`
 * siguen leyendo `raw` completo).
 */
const DIFF_IGNORED_RAW_KEYS = new Set(['path', 'workspaceId', 'tagManagerUrl']);

function withoutDiffNoise(value: unknown): unknown {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(withoutDiffNoise);
  const entries = Object.entries(value as Record<string, unknown>).filter(([key]) => !DIFF_IGNORED_RAW_KEYS.has(key));
  return Object.fromEntries(entries.map(([key, val]) => [key, withoutDiffNoise(val)]));
}

/**
 * `JSON.stringify` puro es sensible al orden de claves — dos objetos con el
 * mismo contenido pero serializados en momentos distintos (snapshot de DB vs.
 * respuesta fresca de la API de GTM) podían compararse como "distintos" y
 * marcar una entidad sin cambios reales como "Modificada" en el Panel de
 * aprobación. Esta variante ordena las claves recursivamente antes de comparar.
 */
function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const keys = Object.keys(value as Record<string, unknown>).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${stableStringify((value as Record<string, unknown>)[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function diffList(live: GtmEntity[], workspace: GtmEntity[]): EntityDiff {
  const liveById = new Map(live.map((entity) => [entity.entityId, entity]));
  const workspaceIds = new Set(workspace.map((entity) => entity.entityId));

  const added: GtmEntity[] = [];
  const modified: GtmEntity[] = [];
  for (const entity of workspace) {
    const liveEntity = liveById.get(entity.entityId);
    if (!liveEntity) added.push(entity);
    else if (stableStringify(withoutDiffNoise(liveEntity.raw)) !== stableStringify(withoutDiffNoise(entity.raw))) modified.push(entity);
  }

  const removed = live.filter((entity) => !workspaceIds.has(entity.entityId));

  return { added, modified, removed };
}

export function computeEntityDiff(live: ContainerState, workspace: ContainerState): EntityDiff {
  const tags = diffList(live.tags, workspace.tags);
  const triggers = diffList(live.triggers, workspace.triggers);
  const variables = diffList(live.variables, workspace.variables);

  return {
    added: [...tags.added, ...triggers.added, ...variables.added],
    modified: [...tags.modified, ...triggers.modified, ...variables.modified],
    removed: [...tags.removed, ...triggers.removed, ...variables.removed],
  };
}
