/**
 * Atribución de entidades: nomenclatura `[Agent] ...`, carpeta dedicada
 * con el nombre real del producto (`AGENT_FOLDER_NAME` = `APP_NAME`, hoy
 * "GTM Tracking Agent" — PLAN carpeta GTM Tracking Agent + Sincronizar), y el registro en la tabla
 * agent_managed_entities (ver DATABASE.md). Ver ARCHITECTURE.md para las
 * tres capas completas y REQUIREMENTS.md para el comportamiento esperado
 * al escanear un contenedor por primera vez (gtm_scan_existing_container).
 */
import { and, eq, inArray } from 'drizzle-orm';
import { db } from '../db/client.js';
import { agentManagedEntities } from '../db/schema.js';
import { childLogger } from '../lib/logger.js';
import { APP_NAME } from '../config/app.js';
import type { GtmClient, GtmPropertyRecord } from './client.js';
import type { EntityType } from './types.js';

const log = childLogger('gtm.attribution');

export const AGENT_NAME_PREFIX = '[Agent]';
/** Nombre real del producto (`APP_NAME`) — nunca un literal de marca hardcodeado (CONVENTIONS.md). */
export const AGENT_FOLDER_NAME = APP_NAME;

/**
 * Prefijo legado de los nombres de entidades del agente.
 *
 * **Ya no se aplica** (pedido explícito del usuario, 2026-09-17: "no es
 * necesario que pongas la nomenclatura [Agent] en los nombres de tag o
 * variables, con que todo esté bajo la carpeta de GTM Tracking Agent es suficiente"). La
 * pertenencia al agente se identifica por la carpeta (`AGENT_FOLDER_NAME`) y
 * por `agent_managed_entities` (que registra IDs, no nombres) — el prefijo era
 * ruido en el contenedor del cliente.
 *
 * Se mantiene la función (ahora identidad) para no romper los llamadores, y
 * `stripAgentPrefix` sigue reconociendo el prefijo viejo: las entidades que ya
 * existen en contenedores reales con `[Agent] ...` se siguen encontrando.
 */
export function withAgentPrefix(name: string): string {
  return name;
}

/** Normaliza un nombre quitándole el prefijo legado `[Agent] ` si lo tiene (para comparar). */
export function stripAgentPrefix(name: string): string {
  const prefixed = `${AGENT_NAME_PREFIX} `;
  return name.startsWith(prefixed) ? name.slice(prefixed.length) : name;
}

/**
 * Encuentra (o crea) la carpeta `AGENT_FOLDER_NAME` del workspace y mueve
 * las entidades recién creadas (o adoptadas, ver gtm_adopt_entity) ahí. No
 * falla la creación/adopción de la entidad si mover a la carpeta falla —
 * sólo lo registra (no es crítico).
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
    log.warn({ err: error, propertyAlias: property.alias }, 'no se pudo mover la entidad a la carpeta Agent-Managed');
  }
}

/** Registra una entidad de GTM como gestionada por el agente. */
export async function recordAgentEntity(
  propertyAlias: string,
  entityType: EntityType | 'template',
  gtmEntityId: string
): Promise<void> {
  await db
    .insert(agentManagedEntities)
    .values({ gtmEntityId, propertyAlias, entityType, createdByAgentAt: new Date() })
    .onConflictDoNothing();
  log.info({ propertyAlias, entityType, gtmEntityId }, 'entidad registrada como gestionada por el agente');
}

/**
 * Elimina el registro de atribución de una entidad (`gtm_delete_tag`/
 * `gtm_delete_trigger`/`gtm_delete_variable`). Tabla de PK compuesta simple,
 * DELETE directo, sin soft-delete (confirmado en DATABASE.md:326-337).
 */
export async function deleteAgentEntity(propertyAlias: string, gtmEntityId: string): Promise<void> {
  await db
    .delete(agentManagedEntities)
    .where(
      and(eq(agentManagedEntities.propertyAlias, propertyAlias), eq(agentManagedEntities.gtmEntityId, gtmEntityId))
    );
}

/**
 * Por qué el agente pausó un tag (`gtm_pause_tag`, REQUIREMENTS.md "④":
 * "indicación clara de qué queda pausado y por qué"). El estado
 * pausado/no-pausado en sí vive en GTM (`Tag.paused`) — esto es solo el
 * motivo, que GTM no tiene dónde guardar. `null` lo borra (`gtm_unpause_tag`).
 */
export async function setPauseReason(propertyAlias: string, gtmEntityId: string, reason: string | null): Promise<void> {
  await db
    .update(agentManagedEntities)
    .set({ pauseReason: reason })
    .where(
      and(eq(agentManagedEntities.propertyAlias, propertyAlias), eq(agentManagedEntities.gtmEntityId, gtmEntityId))
    );
}

/** Lookup en batch para el diff del Panel de aprobación (src/approval/diff.ts) — solo entidades con un motivo guardado. */
export async function getPauseReasons(propertyAlias: string, gtmEntityIds: string[]): Promise<Record<string, string>> {
  if (gtmEntityIds.length === 0) return {};
  const rows = await db
    .select()
    .from(agentManagedEntities)
    .where(
      and(
        eq(agentManagedEntities.propertyAlias, propertyAlias),
        inArray(agentManagedEntities.gtmEntityId, gtmEntityIds)
      )
    );

  const reasons: Record<string, string> = {};
  for (const row of rows) {
    if (row.pauseReason) reasons[row.gtmEntityId] = row.pauseReason;
  }
  return reasons;
}

/** Todas las entidades gestionadas por el agente de una propiedad, opcionalmente filtradas por tipo — usado por la reconciliación del catálogo (Fase 5, ver src/catalog/reconcile.ts). */
export async function listAgentManagedEntities(
  propertyAlias: string,
  entityType?: EntityType
): Promise<Array<{ gtmEntityId: string; entityType: EntityType }>> {
  const condition = entityType
    ? and(eq(agentManagedEntities.propertyAlias, propertyAlias), eq(agentManagedEntities.entityType, entityType))
    : eq(agentManagedEntities.propertyAlias, propertyAlias);
  const rows = await db.select().from(agentManagedEntities).where(condition);
  return rows.map((r) => ({ gtmEntityId: r.gtmEntityId, entityType: r.entityType as EntityType }));
}
