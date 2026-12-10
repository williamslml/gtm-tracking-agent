/**
 * Leer un workspace entero cuesta muchas consultas. Dos consultas bastan para
 * saber si cambió: su estado (qué se modificó respecto de su base, con la huella
 * de cada elemento) y la última versión del contenedor. Si ambas son las de la
 * última lectura, se reutiliza esa lectura. No se reconstruye nada a partir de
 * los cambios: ante cualquier diferencia o duda se vuelve a leer todo.
 *
 * Solo para mostrar. Las guardas previas a publicar leen siempre lo actual.
 */
import { createHash } from 'node:crypto';
import type { tagmanager_v2 } from 'googleapis';
import type { GtmClient, GtmPropertyRecord } from '../gtm/client.js';
import { childLogger } from '../lib/logger.js';
import { createVersionCache, type VersionCache } from '../stape/version-cache.js';

const log = childLogger('approval');

export interface WorkspaceEntities {
  tags: tagmanager_v2.Schema$Tag[];
  triggers: tagmanager_v2.Schema$Trigger[];
  variables: tagmanager_v2.Schema$Variable[];
}

type Reader = Pick<GtmClient, 'listTags' | 'listTriggers' | 'listVariables' | 'getWorkspaceStatus' | 'listVersions'>;

export async function readWorkspace(client: Reader, property: GtmPropertyRecord, workspaceId: string): Promise<WorkspaceEntities> {
  const [tags, triggers, variables] = await Promise.all([
    client.listTags(property, workspaceId),
    client.listTriggers(property, workspaceId),
    client.listVariables(property, workspaceId),
  ]);
  return { tags, triggers, variables };
}

/** Huella del estado actual, o `null` si no se pudo averiguar. */
async function stateOf(client: Reader, property: GtmPropertyRecord, workspaceId: string): Promise<string | null> {
  try {
    const [status, versions] = await Promise.all([client.getWorkspaceStatus(property, workspaceId), client.listVersions(property)]);
    const latest = versions.reduce((max, version) => Math.max(max, Number(version.containerVersionId) || 0), 0);
    return createHash('sha256').update(JSON.stringify({ latest, status })).digest('hex');
  } catch (error) {
    log.warn({ propertyAlias: property.alias, err: error }, 'no se pudo saber si el workspace cambió');
    return null;
  }
}

export function createWorkspaceReader(cache: VersionCache = createVersionCache(true)) {
  return async function read(client: Reader, property: GtmPropertyRecord, workspaceId: string): Promise<WorkspaceEntities> {
    const key = ['workspace', property.alias, property.containerId, workspaceId].join('/');
    // La huella se toma antes de leer: un cambio durante la lectura se verá la próxima vez.
    const state = await stateOf(client, property, workspaceId);
    const cached = state ? await cache.read(key, state) : null;
    if (cached) return cached as unknown as WorkspaceEntities;
    const entities = await readWorkspace(client, property, workspaceId);
    if (state) await cache.write(key, state, entities as unknown as Record<string, unknown>);
    return entities;
  };
}

export const readWorkspaceIfChanged = createWorkspaceReader();
