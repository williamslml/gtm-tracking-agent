/**
 * Registro de propiedades en la tabla gtm_properties (ver DATABASE.md): altas, lecturas y actualizaciones directas, sin llamadas a GTM.
 */
import { and, eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { gtmProperties } from '../db/schema.js';
import { AppError } from '../lib/errors.js';
import type { GtmPropertyRecord } from './gtm-client.js';
import { normalizeTaggingStyles, type TaggingStyle } from './tagging-style.js';

export async function registerProperty(input: {
  alias: string;
  accountId: string;
  containerId: string;
  credentialsRef: string;
  /** A qué organización pertenece (M1/M2, ver DATABASE.md) — obligatorio para una propiedad nueva; sin esto quedaría huérfana y ningún property_access la alcanzaría. */
  organizationId: string;
  /** Con qué cuenta de Google se le otorgó el permiso a las Service Accounts — ver `gtm_properties.grantedViaAccountId`. Opcional: el wizard siempre lo manda, pero no todo caller lo tiene a mano. */
  grantedViaAccountId?: string;
  /** `publicId` real del contenedor (`GTM-XXXXXXX`) — ver comentario en db/schema.ts. Opcional: si no se resuelve en el caller, queda null (se puede completar después con resolveContainerPublicId). */
  containerPublicId?: string;
  /** Dominio real del sitio — obligatorio al conectar (`onboarding-routes.ts`), ver comentario en db/schema.ts. Opcional acá solo para no romper otros callers (ej. tests) que no lo tengan a mano. */
  baseUrl?: string;
  /** Origen del Worker del espacio que sirve el SDK (ya validado por `gtm/sdk-origin.ts`); sin valor, no cambia el que tuviera. */
  sdkOrigin?: string;
}): Promise<GtmPropertyRecord> {
  // El alias es la PK legible de ~9 tablas y `onConflictDoUpdate` lo pisa sin
  // preguntar: si ya existe una propiedad con ese alias pero apunta a OTRO
  // contenedor/organización, el upsert reescribía accountId/containerId/
  // organizationId sobre la fila de la víctima y se quedaba con su historial,
  // su catálogo y su `property_access` (takeover entre organizaciones,
  // hallazgo real de auditoría 2026-09-18). Se rechaza con un error legible.
  const [aliasOwner] = await db.select().from(gtmProperties).where(eq(gtmProperties.alias, input.alias));
  if (aliasOwner && (aliasOwner.accountId !== input.accountId || aliasOwner.containerId !== input.containerId)) {
    throw new AppError(
      'VALIDATION_ERROR',
      `El alias "${input.alias}" ya está en uso por otra propiedad. Elige uno distinto.`
    );
  }

  await db
    .insert(gtmProperties)
    .values({
      ...input,
      activeWorkspaceId: null,
      qaEnvironmentId: null,
      grantedViaAccountId: input.grantedViaAccountId ?? null,
      containerPublicId: input.containerPublicId ?? null,
      baseUrl: input.baseUrl ?? null,
    })
    .onConflictDoUpdate({
      target: gtmProperties.alias,
      set: {
        accountId: input.accountId,
        containerId: input.containerId,
        credentialsRef: input.credentialsRef,
        organizationId: input.organizationId,
        grantedViaAccountId: input.grantedViaAccountId ?? null,
        containerPublicId: input.containerPublicId ?? null,
        baseUrl: input.baseUrl ?? null,
        ...(input.sdkOrigin ? { sdkOrigin: input.sdkOrigin } : {}),
        // Volver a correr el wizard para el mismo alias es una intención
        // explícita de reactivarla, aunque estuviera desconectada.
        disconnectedAt: null,
      },
    });
  return getProperty(input.alias);
}

/** Editar el dominio desde el popup de detalles (pedido explícito) — mismo patrón que `setQaEnvironment`, un UPDATE directo sin cascada (a diferencia de `renamePropertyAlias`, `base_url` no es una FK que otra tabla referencie). */
export async function updatePropertyBaseUrl(alias: string, baseUrl: string): Promise<GtmPropertyRecord> {
  await db.update(gtmProperties).set({ baseUrl }).where(eq(gtmProperties.alias, alias));
  return getProperty(alias);
}

/** Contexto libre de la propiedad para "Knowledge" (ver gtm/knowledge.ts) — mismo patrón que updatePropertyBaseUrl, sin cascada (description no es una FK que otra tabla referencie). */
export async function updatePropertyDescription(alias: string, description: string): Promise<GtmPropertyRecord> {
  await db.update(gtmProperties).set({ description }).where(eq(gtmProperties.alias, alias));
  return getProperty(alias);
}

/**
 * Estilos de etiquetado que admite la propiedad (ver gtm/tagging-style.ts).
 * Se guardan normalizados (sin repetidos, nunca vacío). Quitar `sdk` no
 * desinstala nada del contenedor: solo deja de instalarse el SDK desde GTM Tracking Agent
 * y el chat deja de proponer eventos con ese estilo.
 */
export async function updatePropertyTaggingStyles(alias: string, styles: readonly string[]): Promise<GtmPropertyRecord> {
  let taggingStyles: TaggingStyle[];
  try {
    taggingStyles = normalizeTaggingStyles(styles);
  } catch (error) {
    throw new AppError('VALIDATION_ERROR', error instanceof Error ? error.message : 'Estilos de etiquetado inválidos');
  }
  await getProperty(alias);
  await db.update(gtmProperties).set({ taggingStyles }).where(eq(gtmProperties.alias, alias));
  return getProperty(alias);
}

/**
 * Busca una propiedad por SU CONTENEDOR de GTM (account_id + container_id),
 * no por alias — hace falta para el wizard de onboarding: reconectar es
 * "el mismo contenedor de GTM", no "el mismo texto de alias" (bug real
 * reportado por el usuario: tipear un alias distinto para el mismo
 * contenedor dejaba la propiedad vieja desconectada para siempre y creaba
 * una fila nueva suelta, en vez de reactivar la que ya existía). `alias` no
 * tiene un índice único sobre (account_id, container_id) — puede haber como
 * mucho una fila real por contenedor en la práctica, pero esto no lo
 * garantiza a nivel de esquema, así que devuelve la primera que encuentre.
 */
export async function findPropertyByGtmLocation(
  accountId: string,
  containerId: string
): Promise<{ alias: string; disconnectedAt: Date | null; organizationId: string | null } | null> {
  const [row] = await db
    .select({ alias: gtmProperties.alias, disconnectedAt: gtmProperties.disconnectedAt, organizationId: gtmProperties.organizationId })
    .from(gtmProperties)
    .where(and(eq(gtmProperties.accountId, accountId), eq(gtmProperties.containerId, containerId)));
  return row ?? null;
}

export async function getProperty(alias: string): Promise<GtmPropertyRecord> {
  const [row] = await db.select().from(gtmProperties).where(eq(gtmProperties.alias, alias));
  if (!row) {
    throw new AppError(
      'CONFIG_ERROR',
      `La propiedad "${alias}" no existe o ya no está conectada.`
    );
  }
  return row;
}

/**
 * Desconectar/reconectar una propiedad (Ajustes → Google Tag Manager,
 * "así como me permite agregar, debe permitirme eliminar") — NUNCA borra la
 * fila ni nada relacionado, solo la saca/mete de vuelta en los listados
 * activos (`listAccessibleProperties` filtra por `disconnectedAt IS NULL`).
 * Reversible a propósito: perder acceso/credenciales/historial de una
 * propiedad real por accidente sería mucho peor que dejarla oculta un rato.
 */
export async function setPropertyDisconnected(alias: string, disconnected: boolean): Promise<GtmPropertyRecord> {
  await getProperty(alias); // 404 claro si el alias no existe, antes de tocar nada
  await db
    .update(gtmProperties)
    .set({ disconnectedAt: disconnected ? new Date() : null })
    .where(eq(gtmProperties.alias, alias));
  return getProperty(alias);
}

export async function setActiveWorkspace(alias: string, workspaceId: string): Promise<void> {
  await db.update(gtmProperties).set({ activeWorkspaceId: workspaceId }).where(eq(gtmProperties.alias, alias));
}

/**
 * `workspaces.create_version` de la API de GTM borra el workspace de origen
 * como efecto colateral de crear la versión (documentado en la propia
 * librería `googleapis`: "Creates a Container Version from the entities
 * present in the workspace, deletes the workspace, and sets the base
 * container version to the newly created version") — hallazgo real,
 * 2026-09-14, encontrado investigando por qué "Verificar" (SDK) y,
 * sistémicamente, todo el ciclo QA/Aprobación dejaban `activeWorkspaceId`
 * apuntando a un workspace que GTM ya había borrado. Se llama desde
 * `gtm_create_version` (mcp/tools/gtm.tools.ts) justo después de crear la
 * versión, solo si `workspaceId` coincide con el activo de la propiedad en
 * ESE momento (el `where` es la guarda contra pisar un valor más nuevo
 * seteado mientras tanto) — deja `activeWorkspaceId` en null para que la
 * próxima `gtm_get_or_create_active_workspace` cree uno nuevo en vez de
 * reusar uno inexistente.
 */
export async function clearActiveWorkspaceIfMatches(alias: string, workspaceId: string): Promise<void> {
  await db
    .update(gtmProperties)
    .set({ activeWorkspaceId: null })
    .where(and(eq(gtmProperties.alias, alias), eq(gtmProperties.activeWorkspaceId, workspaceId)));
}

/** Asocia la propiedad al espacio que sirve su SDK (`gtm/sdk-origin.ts` valida y normaliza el origen antes de llamar acá). */
export async function setPropertySdkOrigin(alias: string, sdkOrigin: string): Promise<void> {
  await db.update(gtmProperties).set({ sdkOrigin }).where(eq(gtmProperties.alias, alias));
}

/** Ver comentario de `trackingSdkTagId` en db/schema.ts. Llamado una sola vez, justo después de publicar el tag del SDK con éxito. */
export async function setTrackingSdkTagId(alias: string, tagId: string): Promise<void> {
  await db.update(gtmProperties).set({ trackingSdkTagId: tagId }).where(eq(gtmProperties.alias, alias));
}

export async function setQaEnvironment(alias: string, environmentId: string): Promise<void> {
  await db.update(gtmProperties).set({ qaEnvironmentId: environmentId }).where(eq(gtmProperties.alias, alias));
}
