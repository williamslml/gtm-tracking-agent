/**
 * Atribución de entidades: la carpeta del plugin (`AGENT_FOLDER_NAME`) y el registro por ID en
 * `state.json`. El prefijo `[Agent]` solo se reconoce en nombres que ya lo traen.
 */
import { readState, updateState } from '../store/state.js';
import { AppError } from '../lib/errors.js';
import { childLogger } from '../lib/logger.js';
import { APP_NAME } from '../config/app.js';
import type { GtmClient, GtmPropertyRecord } from './client.js';
import type { EntityType } from './types.js';

const log = childLogger('gtm.attribution');

export const AGENT_NAME_PREFIX = '[Agent]';
export const AGENT_FOLDER_NAME = APP_NAME;

/** Normaliza un nombre quitándole el prefijo `[Agent] ` si lo tiene (para comparar). */
export function stripAgentPrefix(name: string): string {
  const prefixed = `${AGENT_NAME_PREFIX} `;
  return name.startsWith(prefixed) ? name.slice(prefixed.length) : name;
}

/**
 * Encuentra (o crea) la carpeta `AGENT_FOLDER_NAME` del workspace y mueve
 * las entidades recién creadas (o adoptadas, ver gtm_adopt_entity) ahí. No
 * falla la creación/adopción de la entidad si mover a la carpeta falla —
 * solo lo registra (no es crítico).
 */
export async function ensureAgentFolder(
  client: GtmClient,
  property: GtmPropertyRecord,
  workspaceId: string,
  entities: { tagId?: string[]; triggerId?: string[]; variableId?: string[] }
): Promise<void> {
  try {
    const folders = await client.listFolders(property, workspaceId);
    let folder = folders.find((f) => f.name === AGENT_FOLDER_NAME);
    if (!folder) {
      folder = await client.createFolder(property, workspaceId, AGENT_FOLDER_NAME);
    }
    if (!folder.folderId) return;
    await client.moveEntityToFolder(property, workspaceId, folder.folderId, entities);
  } catch (error) {
    log.warn({ err: error, propertyAlias: property.alias }, 'no se pudo mover la entidad a la carpeta del plugin');
  }
}

const isEntity =
  (propertyAlias: string, gtmEntityId: string) => (item: { propertyAlias: string; gtmEntityId: string }) =>
    item.propertyAlias === propertyAlias && item.gtmEntityId === gtmEntityId;

/** Tags, triggers y variables tienen numeración propia en GTM: el tipo es parte de la identidad. */
export async function recordAgentEntity(
  propertyAlias: string,
  entityType: EntityType | 'template',
  gtmEntityId: string
): Promise<void> {
  updateState((state) => {
    if (
      state.managedEntities.some((item) => isEntity(propertyAlias, gtmEntityId)(item) && item.entityType === entityType)
    )
      return;
    state.managedEntities.push({
      gtmEntityId,
      propertyAlias,
      entityType,
      createdAt: new Date().toISOString(),
      pauseReason: null,
    });
  });
}

export async function deleteAgentEntity(
  propertyAlias: string,
  entityType: EntityType,
  gtmEntityId: string
): Promise<void> {
  updateState((state) => {
    state.managedEntities = state.managedEntities.filter(
      (item) => !(isEntity(propertyAlias, gtmEntityId)(item) && item.entityType === entityType)
    );
  });
}

/** Lo que hizo otra persona no se toca hasta que alguien pida incorporarlo: sin registro, su cambio saldría sin pasar por el QA. */
export const isManagedEntity = (propertyAlias: string, entityType: EntityType, gtmEntityId: string): boolean =>
  readState().managedEntities.some(
    (item) => isEntity(propertyAlias, gtmEntityId)(item) && item.entityType === entityType
  );

export function assertManaged(propertyAlias: string, entityType: EntityType, gtmEntityId: string): void {
  if (isManagedEntity(propertyAlias, entityType, gtmEntityId)) return;
  throw new AppError(
    'VALIDATION_ERROR',
    `Este elemento (${entityType} ${gtmEntityId}) ya existía o lo creó otra persona, así que no se cambió. Si la persona quiere que lo cambies, incorpóralo antes con gtm_adopt_entity.`
  );
}

export async function setPauseReason(propertyAlias: string, tagId: string, reason: string | null): Promise<void> {
  updateState((state) => {
    const item = state.managedEntities.find(
      (candidate) => isEntity(propertyAlias, tagId)(candidate) && candidate.entityType === 'tag'
    );
    if (item) item.pauseReason = reason;
  });
}

export async function getPauseReasons(propertyAlias: string, tagIds: string[]): Promise<Record<string, string>> {
  const wanted = new Set(tagIds);
  return Object.fromEntries(
    readState().managedEntities.flatMap((item) =>
      item.propertyAlias === propertyAlias &&
      item.entityType === 'tag' &&
      item.pauseReason &&
      wanted.has(item.gtmEntityId)
        ? [[item.gtmEntityId, item.pauseReason]]
        : []
    )
  );
}

export async function listAgentManagedEntities(
  propertyAlias: string,
  entityType?: EntityType
): Promise<Array<{ gtmEntityId: string; entityType: EntityType }>> {
  return readState().managedEntities.flatMap((item) =>
    item.propertyAlias === propertyAlias &&
    item.entityType !== 'template' &&
    (!entityType || item.entityType === entityType)
      ? [{ gtmEntityId: item.gtmEntityId, entityType: item.entityType }]
      : []
  );
}
