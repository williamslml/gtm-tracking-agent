/**
 * Gap real encontrado en la auditoría del plan de multitenancy: Better Auth
 * sabe sacar a alguien de una organización (`/organization/remove-member`) o
 * borrar la organización entera, pero no tiene ni idea de que existe
 * `property_access` — sin este archivo, sacar a alguien de la organización
 * no le sacaba el acceso a las propiedades (podía seguir aprobando/publicando
 * con una sesión ya vigente), y borrar una organización con propiedades
 * asignadas rompía contra la foreign key (better-sqlite3 corre con
 * `foreign_keys = ON` por default) en vez de fallar con un error legible o
 * limpiar en orden.
 */
import { eq, and } from 'drizzle-orm';
import { db } from '../db/client.js';
import { gtmProperties, member, propertyAccess } from '../db/schema.js';
import { childLogger } from '../lib/logger.js';

const log = childLogger('auth.property-access-cleanup');

/**
 * Al sacar a alguien de una organización, sus roles de property_access EN
 * ESA organización dejan de valer — no en otras (un usuario puede
 * pertenecer a varias).
 */
export async function revokeAccessOnMemberRemoved(organizationId: string, userId: string): Promise<void> {
  await db
    .delete(propertyAccess)
    .where(and(eq(propertyAccess.organizationId, organizationId), eq(propertyAccess.userId, userId)));
  log.info({ organizationId, userId }, 'accesos por propiedad revocados tras salir de la organización');
}

/**
 * Lo mismo cuando la persona sale por su cuenta (`/organization/leave`): Better
 * Auth no llama a `afterRemoveMember` en ese caso. Solo revoca si la membresía
 * ya no existe, así un intento rechazado (por ejemplo, el único dueño) no toca nada.
 */
export async function revokeAccessAfterLeave(organizationId: unknown, userId: unknown): Promise<void> {
  if (typeof organizationId !== 'string' || typeof userId !== 'string') return;
  const [stillMember] = await db
    .select({ id: member.id })
    .from(member)
    .where(and(eq(member.organizationId, organizationId), eq(member.userId, userId)));
  if (stillMember) return;
  await revokeAccessOnMemberRemoved(organizationId, userId);
}

/**
 * Al borrar una organización: sus property_access se van con ella (ya no
 * tienen sentido), pero las gtm_properties NO se borran — representan
 * contenedores reales de GTM, no algo para perder por borrar un registro
 * local. Quedan con organizationId null, mismo estado que una propiedad
 * recién registrada antes de asignarle organización.
 */
export async function detachPropertiesOnOrganizationDeleted(organizationId: string): Promise<void> {
  await db.delete(propertyAccess).where(eq(propertyAccess.organizationId, organizationId));
  await db.update(gtmProperties).set({ organizationId: null }).where(eq(gtmProperties.organizationId, organizationId));
  log.info({ organizationId }, 'propiedades desvinculadas tras borrar la organización');
}
