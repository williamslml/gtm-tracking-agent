/**
 * Rol granular por propiedad — ver DATABASE.md y el plan de multitenancy.
 * Independiente del rol de organización de Better Auth (owner/admin/member,
 * que solo gobierna administración de la organización en sí): estos cuatro
 * roles son los que de verdad importan para todo lo que toca GTM.
 */
import { randomUUID } from 'node:crypto';
import { and, eq, isNotNull, isNull } from 'drizzle-orm';
import { db } from '../db/client.js';
import { gtmProperties, member, propertyAccess, user } from '../db/schema.js';
import { AppError } from '../lib/errors.js';
import { childLogger } from '../lib/logger.js';
import type { GtmPropertyRecord } from '../gtm/client.js';
import type { TaggingStyle } from '../gtm/tagging-style.js';

const log = childLogger('access.property-access');

export type PropertyRole = 'viewer' | 'editor' | 'approver' | 'admin';

/** Orden de menor a mayor privilegio — usado por authorize() en M3 para comparar "rol mínimo requerido". */
export const PROPERTY_ROLE_RANK: Record<PropertyRole, number> = {
  viewer: 0,
  editor: 1,
  approver: 2,
  admin: 3,
};

export interface PropertyAccessGrant {
  userId: string;
  email: string;
  role: PropertyRole;
}

/**
 * Rol de un usuario sobre una propiedad puntual, o null si no tiene ninguno.
 *
 * `organizationId` (obligatorio, no opcional): gap real encontrado en esta
 * auditoría — a diferencia de `listAccessibleProperties`/`listAccessiblePropertiesForUser`
 * (mismo archivo, ya corregidas antes por el mismo motivo), esta función
 * seguía sin acotar por organización. Es la que usa `authorize()`
 * (`apps/backend/src/lib/authorize.ts`), el gate real de TODAS las rutas
 * `/api/properties/:alias/*` sensibles (publicar, revertir, aprobar,
 * rechazar, correr QA, otorgar/revocar acceso) que no tienen ya un chequeo
 * manual de `property.organizationId === session.activeOrganizationId` —
 * sin este filtro, un usuario con `property_access` legítimo sobre una
 * propiedad de la Organización A podía seguir publicando/revirtiendo esa
 * propiedad con la Organización B activa, rompiendo la invariante de
 * aislamiento por organización que el resto del sistema sí respeta. Firma
 * obligatoria (no opcional con fail-closed silencioso, a diferencia de las
 * otras dos) porque acá solo hay 2 llamadores, ambos migrados en el mismo
 * cambio — TypeScript garantiza que no quede ningún caller sin pasarlo.
 */
export async function getPropertyRole(
  propertyAlias: string,
  userId: string,
  organizationId: string | null
): Promise<PropertyRole | null> {
  if (!organizationId) return null;
  const [row] = await db
    .select()
    .from(propertyAccess)
    .where(
      and(
        eq(propertyAccess.propertyAlias, propertyAlias),
        eq(propertyAccess.userId, userId),
        eq(propertyAccess.organizationId, organizationId)
      )
    );
  return (row?.role as PropertyRole | undefined) ?? null;
}

/**
 * Todas las propiedades donde un usuario tiene algún rol, con ese rol —
 * usado para filtrar listados (nunca "traer todo y filtrar en JS", ver
 * principio de defensa en profundidad).
 *
 * `organizationId`: gap real encontrado (pedido explícito del usuario) —
 * `property_access` es por-usuario, sin importar de qué organización es
 * cada propiedad; un usuario que pertenece a 2+ organizaciones veía acá
 * (y por lo tanto en el gate real de RBAC del Chat, `restrictToolsToAccessibleProperties`
 * en src/ai/chat.ts) propiedades de TODAS sus organizaciones, no solo la
 * activa. Opcional por compatibilidad con callers que todavía no migraron
 * a pasarlo — pero sin él, fail-closed: devuelve vacío, nunca "todo".
 */
export async function listAccessiblePropertiesForUser(
  userId: string,
  organizationId?: string | null
): Promise<
  Array<{
    propertyAlias: string;
    role: PropertyRole;
    baseUrl: string | null;
    description: string | null;
    taggingStyles: TaggingStyle[];
  }>
> {
  if (!organizationId) return [];
  const rows = await db
    .select({
      propertyAlias: propertyAccess.propertyAlias,
      role: propertyAccess.role,
      baseUrl: gtmProperties.baseUrl,
      description: gtmProperties.description,
      taggingStyles: gtmProperties.taggingStyles,
    })
    .from(propertyAccess)
    .innerJoin(gtmProperties, eq(gtmProperties.alias, propertyAccess.propertyAlias))
    .where(and(eq(propertyAccess.userId, userId), eq(gtmProperties.organizationId, organizationId)));
  return rows.map((row) => ({
    propertyAlias: row.propertyAlias,
    role: row.role as PropertyRole,
    baseUrl: row.baseUrl,
    description: row.description,
    taggingStyles: row.taggingStyles,
  }));
}

/**
 * Propiedades donde el usuario tiene algún rol, con sus datos completos —
 * usada por `GET /api/properties` (Panel de conexión) y el catálogo
 * cross-propiedad. Filtra en el SQL mismo (join, no "traer todo y filtrar
 * en JS") — capa 3 de la defensa en profundidad del plan de multitenancy.
 *
 * `organizationId`: mismo gap real que `listAccessiblePropertiesForUser` de
 * arriba — sin acotar acá, un usuario con propiedades en 2+ organizaciones
 * las veía todas mezcladas sin importar cuál organización tenía activa.
 * Fail-closed sin `organizationId`: vacío, nunca "todo".
 */
export async function listAccessibleProperties(
  userId: string,
  organizationId?: string | null
): Promise<GtmPropertyRecord[]> {
  if (!organizationId) return [];
  const rows = await db
    .select({
      alias: gtmProperties.alias,
      accountId: gtmProperties.accountId,
      containerId: gtmProperties.containerId,
      credentialsRef: gtmProperties.credentialsRef,
      activeWorkspaceId: gtmProperties.activeWorkspaceId,
      qaEnvironmentId: gtmProperties.qaEnvironmentId,
      organizationId: gtmProperties.organizationId,
      containerPublicId: gtmProperties.containerPublicId,
      baseUrl: gtmProperties.baseUrl,
      // Bug real corregido (2026-09-14, hallazgo del usuario: "la
      // descripción no se guarda" — sí se guardaba, esta consulta nunca la
      // devolvía): faltaba acá, así que el popup de detalles siempre
      // mostraba "Sin definir" al reabrir después de editarla, aunque
      // `updatePropertyDescription` (que hace `SELECT *`) sí la persistiera
      // bien — la vista recién guardada se veía correcta (viene directo de
      // la respuesta del POST), pero cualquier refetch de la lista la perdía.
      description: gtmProperties.description,
      trackingSdkTagId: gtmProperties.trackingSdkTagId,
      sdkOrigin: gtmProperties.sdkOrigin,
      taggingStyles: gtmProperties.taggingStyles,
    })
    .from(gtmProperties)
    .innerJoin(propertyAccess, eq(propertyAccess.propertyAlias, gtmProperties.alias))
    .where(
      and(
        eq(propertyAccess.userId, userId),
        eq(gtmProperties.organizationId, organizationId),
        isNull(gtmProperties.disconnectedAt)
      )
    );
  return rows;
}

/**
 * Propiedades desconectadas de una organización — para poder reconectarlas
 * desde Ajustes → Google Tag Manager. A diferencia de `listAccessibleProperties`,
 * filtra por `organizationId` directo (no por `property_access`): desconectar
 * es una acción de org-admin (`requireOrgAdmin`), no de rol por propiedad, y
 * quien la desconectó puede no ser la misma persona que la reconecta después.
 */
export async function listDisconnectedPropertiesForOrg(
  organizationId: string
): Promise<Array<{ alias: string; accountId: string; containerId: string; disconnectedAt: Date | null }>> {
  const rows = await db
    .select({
      alias: gtmProperties.alias,
      accountId: gtmProperties.accountId,
      containerId: gtmProperties.containerId,
      disconnectedAt: gtmProperties.disconnectedAt,
    })
    .from(gtmProperties)
    .where(and(eq(gtmProperties.organizationId, organizationId), isNotNull(gtmProperties.disconnectedAt)));
  return rows;
}

/** Accesos vigentes de una propiedad, con el email de cada usuario — para la pantalla de administración de "Miembros y roles". */
export async function listPropertyAccessGrants(propertyAlias: string): Promise<PropertyAccessGrant[]> {
  const rows = await db
    .select({ userId: propertyAccess.userId, role: propertyAccess.role, email: user.email })
    .from(propertyAccess)
    .innerJoin(user, eq(user.id, propertyAccess.userId))
    .where(eq(propertyAccess.propertyAlias, propertyAlias));
  return rows.map((row) => ({ userId: row.userId, email: row.email, role: row.role as PropertyRole }));
}

/**
 * Otorga (o cambia, si ya existía) el rol de un usuario sobre una propiedad.
 * Un solo INSERT ... ON CONFLICT DO UPDATE, no un SELECT seguido de un
 * INSERT/UPDATE separado — encontrado en la auditoría del plan de
 * multitenancy: dos llamadas a esta función para el mismo (propertyAlias,
 * userId) casi al mismo tiempo (ej. doble click en el selector de rol de
 * "Miembros y roles") podían intercalarse entre el SELECT y la escritura y
 * violar la constraint UNIQUE de property_access, en vez de simplemente
 * quedarse con el último rol pedido.
 *
 * Exige que `userId` sea miembro de `organizationId` (tabla `member` de
 * Better Auth) — gap real encontrado en auditoría: sin este chequeo, un
 * admin de UNA propiedad podía otorgar cualquier rol (incluido `admin`) a un
 * `userId` arbitrario que ni siquiera perteneciera a la organización dueña
 * de la propiedad, con solo conocer ese id. `property_access` nunca debe
 * tener una fila para alguien que la organización no invitó.
 */
export async function grantPropertyAccess(
  propertyAlias: string,
  organizationId: string,
  userId: string,
  role: PropertyRole
): Promise<void> {
  const [membership] = await db
    .select({ id: member.id })
    .from(member)
    .where(and(eq(member.organizationId, organizationId), eq(member.userId, userId)));
  if (!membership) {
    throw new AppError(
      'VALIDATION_ERROR',
      `El usuario "${userId}" no es integrante de la organización dueña de "${propertyAlias}"`
    );
  }

  await db
    .insert(propertyAccess)
    .values({ id: randomUUID(), propertyAlias, organizationId, userId, role, createdAt: new Date() })
    .onConflictDoUpdate({
      target: [propertyAccess.propertyAlias, propertyAccess.userId],
      set: { role },
    });
  log.info({ propertyAlias, userId, role }, 'rol de propiedad otorgado/actualizado');
}

/** Revoca el acceso de un usuario a una propiedad puntual — deja de aparecer para él en cualquier listado. */
export async function revokePropertyAccess(propertyAlias: string, userId: string): Promise<void> {
  await db
    .delete(propertyAccess)
    .where(and(eq(propertyAccess.propertyAlias, propertyAlias), eq(propertyAccess.userId, userId)));
  log.info({ propertyAlias, userId }, 'acceso a propiedad revocado');
}
