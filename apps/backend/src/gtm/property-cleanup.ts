/**
 * Retención de propiedades desconectadas (pedido explícito del usuario:
 * "si pasa más de 90 días sin reconectar se borra") — a diferencia de
 * `setPropertyDisconnected` (reversible, no toca nada más), esto es un
 * BORRADO REAL y en cascada de la propiedad y todo lo que la referencia:
 * accesos, conexiones de plataforma, historial de QA/aprobaciones/publicaciones,
 * catálogo de eventos publicados, contratos de evento, entidades
 * gestionadas por el agente. Corre solo desde el cron de Inngest
 * (`cleanupExpiredDisconnectedProperties`, src/qa/inngest-functions.ts) —
 * nunca desde una acción de usuario en caliente.
 *
 * Sin transacción explícita (better-sqlite3 + drizzle exigiría un callback
 * síncrono, y este archivo sigue la misma convención de awaits secuenciales
 * que el resto del código) — por eso el orden importa: la fila de
 * `gtm_properties` se borra SIEMPRE última, así un corte a mitad de camino
 * deja huérfanos inofensivos (todavía apuntan a una propiedad que existe)
 * que el cron de mañana termina de limpiar, en vez de una propiedad borrada
 * con referencias colgando.
 */
import { and, eq, isNotNull, lt, or } from 'drizzle-orm';
import { db } from '../db/client.js';
import {
  agentManagedEntities,
  approvalRecords,
  elementPicks,
  eventContracts,
  gtmProperties,
  pendingItems,
  platformConsents,
  propertyAccess,
  propertyValidationSettings,
  publishedEventsCatalog,
  publishHistory,
  rejections,
  tagPlacementPolicies,
  tagPlacementPolicyPairs,
} from '../db/schema.js';
import { childLogger } from '../lib/logger.js';

const log = childLogger('gtm.property-cleanup');

export const DISCONNECTED_PROPERTY_RETENTION_DAYS = 90;

/**
 * Borra una propiedad puntual y TODO lo relacionado. Idempotente — correrla
 * dos veces sobre el mismo alias (ej. tras un corte a mitad de camino) no
 * falla, la segunda vuelta simplemente no encuentra nada que borrar.
 */
export async function hardDeleteProperty(alias: string): Promise<void> {
  await db
    .delete(eventContracts)
    .where(or(eq(eventContracts.emitterProperty, alias), eq(eventContracts.receiverProperty, alias)));
  await db.delete(agentManagedEntities).where(eq(agentManagedEntities.propertyAlias, alias));
  await db.delete(pendingItems).where(eq(pendingItems.propertyAlias, alias));
  await db.delete(approvalRecords).where(eq(approvalRecords.propertyAlias, alias));
  await db.delete(rejections).where(eq(rejections.propertyAlias, alias));
  await db.delete(publishHistory).where(eq(publishHistory.propertyAlias, alias));
  // Borra también su estado e historial de validación (FK con ON DELETE CASCADE).
  await db.delete(publishedEventsCatalog).where(eq(publishedEventsCatalog.propertyAlias, alias));
  await db.delete(propertyValidationSettings).where(eq(propertyValidationSettings.propertyAlias, alias));
  await db.delete(propertyAccess).where(eq(propertyAccess.propertyAlias, alias));
  // Sin FK: si quedaran, un alias reutilizado heredaría consentimientos ajenos.
  await db.delete(platformConsents).where(eq(platformConsents.propertyAlias, alias));
  await db.delete(elementPicks).where(eq(elementPicks.propertyAlias, alias));

  // La política de ubicación de tags es POR ORGANIZACIÓN, no por propiedad —
  // borrar la propiedad no debe borrar la política entera de la org. Pero un
  // par exige sus 2 propiedades, así que un par que apuntaba a esta propiedad
  // se elimina entero (dejar un "split" con refs rotas sería un estado
  // inválido que el chat o la UI podrían reescribir en silencio). Si una org
  // queda en 'split_by_type' pero sin ningún par, se la vuelve a
  // 'independent' (default coherente).
  const affectedOrgs = await db
    .select({ organizationId: tagPlacementPolicyPairs.organizationId })
    .from(tagPlacementPolicyPairs)
    .where(
      or(eq(tagPlacementPolicyPairs.customHtmlProperty, alias), eq(tagPlacementPolicyPairs.listenerProperty, alias))
    );
  await db
    .delete(tagPlacementPolicyPairs)
    .where(
      or(eq(tagPlacementPolicyPairs.customHtmlProperty, alias), eq(tagPlacementPolicyPairs.listenerProperty, alias))
    );
  for (const { organizationId } of affectedOrgs) {
    const remaining = await db
      .select({ position: tagPlacementPolicyPairs.position })
      .from(tagPlacementPolicyPairs)
      .where(eq(tagPlacementPolicyPairs.organizationId, organizationId));
    if (remaining.length === 0) {
      await db.update(tagPlacementPolicies).set({ mode: 'independent' }).where(eq(tagPlacementPolicies.organizationId, organizationId));
    }
  }

  await db.delete(gtmProperties).where(eq(gtmProperties.alias, alias));
}

/**
 * Todas las propiedades desconectadas hace más de `DISCONNECTED_PROPERTY_RETENTION_DAYS`
 * días — usado por el cron diario. Devuelve los alias borrados para poder
 * loguearlos (nadie más se entera de este borrado si no queda ni un log).
 */
export async function cleanupExpiredDisconnectedProperties(now: Date = new Date()): Promise<string[]> {
  const cutoff = new Date(now.getTime() - DISCONNECTED_PROPERTY_RETENTION_DAYS * 24 * 60 * 60 * 1000);
  const expired = await db
    .select({ alias: gtmProperties.alias })
    .from(gtmProperties)
    .where(and(isNotNull(gtmProperties.disconnectedAt), lt(gtmProperties.disconnectedAt, cutoff)));

  for (const { alias } of expired) {
    await hardDeleteProperty(alias);
    log.info(
      { alias },
      `propiedad desconectada hace más de ${DISCONNECTED_PROPERTY_RETENTION_DAYS} días, borrada definitivamente`
    );
  }
  return expired.map((row) => row.alias);
}
