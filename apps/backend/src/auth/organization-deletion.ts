/**
 * Renombrar y eliminar una organización (pedido explícito: "al hacerle
 * click a la organización, puedo cambiar el nombre... el editar nombre
 * siempre se podrá, pero el eliminar, también, solo que con la condición de
 * que se elimine todo lo relacionado a ello y un plazo máximo de 90 días;
 * solo se elimina al instante si fue creada por casualidad y no tiene
 * nada"). Renombrar no tiene nada acá — `authClient.organization.update()`
 * de Better Auth ya alcanza (ver apps/frontend/hooks/use-rename-organization.ts).
 *
 * Este módulo mira solo la parte de ELIMINAR, mirroreando a propósito el
 * patrón de retención de 90 días que ya existe para propiedades
 * desconectadas (src/gtm/property-cleanup.ts) en vez de inventar una cascada
 * paralela:
 *
 * - Organización SIN propiedades (conectadas o desconectadas, da igual) →
 *   "no tiene nada" → se borra al instante, de verdad, acá mismo.
 * - Organización CON propiedades → pedir la eliminación las DESCONECTA ahora
 *   (revoca el acceso real en GTM, reutilizando `disconnectPropertyWithRevoke`,
 *   ya existente y testeado) y anota el pedido en `organization_deletion_requests`.
 *   El cron de 90 días de propiedades desconectadas que YA EXISTE
 *   (`cleanupExpiredDisconnectedProperties`) es el que las borra en cascada
 *   de verdad, por su propio plazo — nunca una cascada nueva acá. La
 *   organización recién se borra cuando queda en cero propiedades, lo cual
 *   mantiene intacta la invariante ya documentada en DATABASE.md: ninguna
 *   propiedad se borra COMO EFECTO SECUNDARIO de borrar una organización.
 *
 * El borrado real (inmediato o al vencer el plazo) usa `db.delete(organization)`
 * directo, no `authClient.organization.delete()` — mismo patrón ya probado
 * en `unverified-account-cleanup.ts`: el hook `beforeDeleteOrganization` de
 * Better Auth solo dispara desde su propio adapter, nunca desde un delete
 * crudo ni desde un cron sin sesión/headers.
 */
import { and, eq, isNull, lt } from 'drizzle-orm';
import { db } from '../db/client.js';
import { gtmProperties, member, organization, organizationDeletionRequests, session } from '../db/schema.js';
import { AppError } from '../lib/errors.js';
import { childLogger } from '../lib/logger.js';
import { disconnectPropertyWithRevoke } from '../gtm/client.js';
import { DISCONNECTED_PROPERTY_RETENTION_DAYS } from '../gtm/property-cleanup.js';
import { detachPropertiesOnOrganizationDeleted } from './property-access-cleanup.js';

const log = childLogger('auth.organization-deletion');

/** Los dos relojes (propiedades desconectadas, organización pendiente de borrado) vencen siempre juntos por construcción, no por coincidencia. */
export const ORGANIZATION_DELETION_GRACE_DAYS = DISCONNECTED_PROPERTY_RETENTION_DAYS;

export interface OrganizationDeletionStatus {
  pendingDeletion: boolean;
  requestedAt: Date | null;
  daysUntilDeletion: number | null;
  propertyCount: number;
}

export type RequestOrganizationDeletionResult =
  | { deleted: true }
  | { deleted: false; requestedAt: Date; daysUntilDeletion: number; disconnected: string[]; revokeFailures: string[] };

/** Única definición server-side de "no tiene nada" — conectadas Y desconectadas por igual, nunca solo las activas. */
export async function countOrganizationProperties(organizationId: string): Promise<number> {
  const rows = await db
    .select({ alias: gtmProperties.alias })
    .from(gtmProperties)
    .where(eq(gtmProperties.organizationId, organizationId));
  return rows.length;
}

/**
 * Cuántas propiedades ACTIVAS (conectadas, `disconnectedAt IS NULL`) tiene
 * cada organización del usuario — a diferencia de `countOrganizationProperties`
 * (una sola organización, cuenta conectadas Y desconectadas para decidir si
 * está "vacía"), esto es para el badge de estado del selector del sidebar
 * (`WorkspacePicker`): organizaciones sin ninguna propiedad activa no
 * aparecen en el resultado — el llamador trata "ausente" como 0.
 */
export async function countActivePropertiesByOrganization(userId: string): Promise<Map<string, number>> {
  const rows = await db
    .select({ organizationId: member.organizationId, alias: gtmProperties.alias })
    .from(member)
    .innerJoin(
      gtmProperties,
      and(eq(gtmProperties.organizationId, member.organizationId), isNull(gtmProperties.disconnectedAt))
    )
    .where(eq(member.userId, userId));

  const counts = new Map<string, number>();
  for (const row of rows) {
    counts.set(row.organizationId, (counts.get(row.organizationId) ?? 0) + 1);
  }
  return counts;
}

export async function getOrganizationDeletionStatus(
  organizationId: string,
  now: Date = new Date()
): Promise<OrganizationDeletionStatus> {
  const [request] = await db
    .select({ requestedAt: organizationDeletionRequests.requestedAt })
    .from(organizationDeletionRequests)
    .where(eq(organizationDeletionRequests.organizationId, organizationId));
  const propertyCount = await countOrganizationProperties(organizationId);

  if (!request) return { pendingDeletion: false, requestedAt: null, daysUntilDeletion: null, propertyCount };

  const elapsedDays = (now.getTime() - request.requestedAt.getTime()) / (24 * 60 * 60 * 1000);
  const daysUntilDeletion = Math.max(0, Math.ceil(ORGANIZATION_DELETION_GRACE_DAYS - elapsedDays));
  return { pendingDeletion: true, requestedAt: request.requestedAt, daysUntilDeletion, propertyCount };
}

/**
 * Único punto de borrado real de una organización, usado tanto por el
 * borrado inmediato (organización vacía) como por el cron al vencer el
 * plazo. Fail-closed: nunca borra si todavía quedan propiedades.
 * `member`/`invitation`/`tag_placement_policies`/`organization_deletion_requests`
 * cascadean solos (`onDelete: 'cascade'` hacia `organization.id` en el schema).
 */
export async function deleteEmptyOrganization(organizationId: string): Promise<void> {
  const remaining = await countOrganizationProperties(organizationId);
  if (remaining > 0) {
    throw new AppError(
      'VALIDATION_ERROR',
      'Esta organización todavía tiene propiedades conectadas. Desconéctalas antes de eliminarla.'
    );
  }
  await detachPropertiesOnOrganizationDeleted(organizationId); // no-op idempotente con 0 propiedades, pero también borra property_access residual
  // `session.active_organization_id` no tiene FK (gap real, ver DATABASE.md)
  // — Better Auth solo limpia la sesión de quien ejecuta el borrado; sin
  // esto, la sesión de cualquier OTRO miembro que tuviera esta organización
  // activa queda apuntando a un id que ya no existe.
  await db.update(session).set({ activeOrganizationId: null }).where(eq(session.activeOrganizationId, organizationId));
  await db.delete(organization).where(eq(organization.id, organizationId));
  log.info({ organizationId }, 'organización borrada');
}

/**
 * "el editar nombre siempre se podrá, pero el eliminar, también solo que con
 * la condición..." — acá se decide cuál de las dos ramas corre.
 */
export async function requestOrganizationDeletion(
  organizationId: string,
  userId: string
): Promise<RequestOrganizationDeletionResult> {
  const propertyCount = await countOrganizationProperties(organizationId);
  if (propertyCount === 0) {
    await deleteEmptyOrganization(organizationId);
    return { deleted: true };
  }

  const connectedProperties = await db
    .select({ alias: gtmProperties.alias })
    .from(gtmProperties)
    .where(and(eq(gtmProperties.organizationId, organizationId), isNull(gtmProperties.disconnectedAt)));

  const disconnected: string[] = [];
  const revokeFailures: string[] = [];
  for (const { alias } of connectedProperties) {
    const result = await disconnectPropertyWithRevoke(alias);
    disconnected.push(result.property.alias);
    revokeFailures.push(...result.revokeFailures);
  }

  const requestedAt = new Date();
  await db
    .insert(organizationDeletionRequests)
    .values({ organizationId, requestedAt, requestedBy: userId })
    .onConflictDoUpdate({
      target: organizationDeletionRequests.organizationId,
      set: { requestedAt, requestedBy: userId },
    });

  log.info(
    { organizationId, disconnected },
    `eliminación de organización pedida — se borra en ${ORGANIZATION_DELETION_GRACE_DAYS} días si sigue vacía`
  );
  return {
    deleted: false,
    requestedAt,
    daysUntilDeletion: ORGANIZATION_DELETION_GRACE_DAYS,
    disconnected,
    revokeFailures,
  };
}

/**
 * No reconecta las propiedades que se desconectaron al pedir la
 * eliminación (decisión explícita) — reconectar en masa puede fallar
 * parcialmente (la cuenta de Google actual puede no ser Admin de todas las
 * cuentas de GTM involucradas) y dejaría un estado a medias difícil de
 * comunicar. Quedan desconectadas, se reconectan una por una desde Ajustes →
 * Google Tag Manager (pantalla ya existente).
 */
export async function cancelOrganizationDeletion(organizationId: string): Promise<void> {
  await db.delete(organizationDeletionRequests).where(eq(organizationDeletionRequests.organizationId, organizationId));
  log.info({ organizationId }, 'eliminación de organización cancelada');
}

/**
 * Corre desde el cron diario (ver src/qa/inngest-functions.ts), después del
 * paso que borra las propiedades desconectadas vencidas — así el chequeo de
 * "cero propiedades" de acá siempre ve el estado ya actualizado del día.
 */
export async function cleanupExpiredOrganizationDeletions(now: Date = new Date()): Promise<string[]> {
  const cutoff = new Date(now.getTime() - ORGANIZATION_DELETION_GRACE_DAYS * 24 * 60 * 60 * 1000);
  const expired = await db
    .select({ organizationId: organizationDeletionRequests.organizationId })
    .from(organizationDeletionRequests)
    .where(lt(organizationDeletionRequests.requestedAt, cutoff));

  const deleted: string[] = [];
  for (const { organizationId } of expired) {
    // Fail-closed: si alguien registró o reconectó una propiedad DESPUÉS de
    // pedir la eliminación, esos datos nunca estuvieron bajo el aviso de 90
    // días — no se fuerza nada, se reintenta en la corrida de mañana.
    const remaining = await countOrganizationProperties(organizationId);
    if (remaining > 0) {
      log.warn(
        { organizationId, remaining },
        'plazo de eliminación vencido pero la organización todavía tiene propiedades — no se borra, se reintenta mañana'
      );
      continue;
    }
    await deleteEmptyOrganization(organizationId);
    deleted.push(organizationId);
    log.info(
      { organizationId },
      `organización con eliminación pedida hace más de ${ORGANIZATION_DELETION_GRACE_DAYS} días, borrada definitivamente`
    );
  }
  return deleted;
}
