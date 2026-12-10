/**
 * Renombrar el alias de una propiedad — pedido explícito: "una vez vinculado
 * la propiedad, desde el popup de detalles, se puede editar el nombre del
 * alias". `alias` es la PRIMARY KEY de `gtm_properties`, referenciada por
 * las mismas ~9 tablas que documenta property-cleanup.ts (pending_items,
 * event_contracts, agent_managed_entities, tag_placement_policy_pairs,
 * approval_records, rejections, publish_history, published_events_catalog,
 * property_access).
 *
 * SQLite corre con `foreign_keys=ON` (default de better-sqlite3) — un UPDATE directo
 * de `gtm_properties.alias` fallaría mientras exista cualquier fila hija
 * apuntando todavía al alias viejo (NO ACTION es el default de SQLite ante
 * un UPDATE de la fila padre, no hay `ON UPDATE CASCADE` declarado en
 * ninguna de estas FKs). Estrategia seria: insertar primero una fila NUEVA
 * en `gtm_properties` con el alias nuevo (copia de los mismos datos) —
 * recién ahí, con las dos filas (vieja y nueva) coexistiendo, repuntar cada
 * hijo del alias viejo al nuevo sin violar ninguna FK en el camino — y solo
 * al final borrar la fila vieja, cuando ya no le queda ningún hijo.
 *
 * Todo dentro de una transacción real de better-sqlite3 (síncrona) — a
 * diferencia del resto de este proyecto (ver comentario de
 * hardDeleteProperty en property-cleanup.ts, que decidió NO usar
 * transacciones porque un corte a mitad de camino ahí deja huérfanos
 * inofensivos). Acá un corte a mitad de camino sería mucho peor: alias
 * viejo Y nuevo coexistiendo con los hijos repartidos entre los dos —
 * justifica la excepción.
 */
import { eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import {
  agentManagedEntities,
  approvalRecords,
  catalogEventValidations,
  catalogEventValidationState,
  elementPicks,
  eventContracts,
  ga4AlertHistory,
  ga4AlertRules,
  ga4EventParamsHourly,
  ga4MetricsBaselines,
  ga4MetricsHourly,
  ga4MetricsPropertyDaily,
  ga4PropertyMappings,
  gtmProperties,
  pendingItems,
  platformConsents,
  propertyAccess,
  propertyValidationSettings,
  publishedEventsCatalog,
  publishHistory,
  rejections,
  tagPlacementPolicyPairs,
  gtmPropertyRoles,
  gtmPropertyRelations,
} from '../db/schema.js';
import { AppError } from '../lib/errors.js';
import type { GtmPropertyRecord } from './client.js';

export async function renamePropertyAlias(oldAlias: string, newAlias: string): Promise<GtmPropertyRecord> {
  const trimmedNewAlias = newAlias.trim();
  if (!trimmedNewAlias) {
    throw new AppError('VALIDATION_ERROR', 'El alias no puede quedar vacío.');
  }
  if (trimmedNewAlias === oldAlias) {
    const [unchanged] = await db.select().from(gtmProperties).where(eq(gtmProperties.alias, oldAlias));
    if (!unchanged) throw new AppError('CONFIG_ERROR', `La propiedad "${oldAlias}" no existe o ya no está conectada.`);
    return unchanged;
  }

  const [conflict] = await db
    .select({ alias: gtmProperties.alias })
    .from(gtmProperties)
    .where(eq(gtmProperties.alias, trimmedNewAlias));
  if (conflict) {
    throw new AppError('VALIDATION_ERROR', `Ya existe una propiedad con el alias "${trimmedNewAlias}". Elige uno distinto.`);
  }

  db.transaction((tx) => {
    const [property] = tx.select().from(gtmProperties).where(eq(gtmProperties.alias, oldAlias)).all();
    if (!property) throw new AppError('CONFIG_ERROR', `La propiedad "${oldAlias}" no existe o ya no está conectada.`);

    // Si la propiedad está CONECTADA, las dos filas (vieja y nueva)
    // coexistirían un instante con el mismo (account_id, container_id) y
    // ambas con disconnected_at NULL — violaría gtm_properties_active_location_uidx
    // (control de duplicados: a lo sumo una propiedad ACTIVA por contenedor).
    // Se desconecta la vieja de manera puramente transitoria (nunca revoca
    // nada en GTM, es solo la fila dentro de esta misma transacción) para
    // que la fila NUEVA sea la única con disconnected_at NULL; la vieja se
    // borra dos líneas más abajo de todos modos.
    if (!property.disconnectedAt) {
      tx.update(gtmProperties).set({ disconnectedAt: new Date() }).where(eq(gtmProperties.alias, oldAlias)).run();
    }

    tx.insert(gtmProperties)
      .values({ ...property, alias: trimmedNewAlias })
      .run();

    tx.update(agentManagedEntities)
      .set({ propertyAlias: trimmedNewAlias })
      .where(eq(agentManagedEntities.propertyAlias, oldAlias))
      .run();
    tx.update(pendingItems)
      .set({ propertyAlias: trimmedNewAlias })
      .where(eq(pendingItems.propertyAlias, oldAlias))
      .run();
    tx.update(eventContracts)
      .set({ emitterProperty: trimmedNewAlias })
      .where(eq(eventContracts.emitterProperty, oldAlias))
      .run();
    tx.update(eventContracts)
      .set({ receiverProperty: trimmedNewAlias })
      .where(eq(eventContracts.receiverProperty, oldAlias))
      .run();
    tx.update(tagPlacementPolicyPairs)
      .set({ customHtmlProperty: trimmedNewAlias })
      .where(eq(tagPlacementPolicyPairs.customHtmlProperty, oldAlias))
      .run();
    tx.update(tagPlacementPolicyPairs)
      .set({ listenerProperty: trimmedNewAlias })
      .where(eq(tagPlacementPolicyPairs.listenerProperty, oldAlias))
      .run();
    // Rol, alcance y relaciones tienen `onDelete: 'cascade'`: se repuntan
    // antes de borrar la fila vieja para no perderlos.
    tx.update(gtmPropertyRoles)
      .set({ propertyAlias: trimmedNewAlias })
      .where(eq(gtmPropertyRoles.propertyAlias, oldAlias))
      .run();
    tx.update(gtmPropertyRelations)
      .set({ trackingAlias: trimmedNewAlias })
      .where(eq(gtmPropertyRelations.trackingAlias, oldAlias))
      .run();
    tx.update(gtmPropertyRelations)
      .set({ builderAlias: trimmedNewAlias })
      .where(eq(gtmPropertyRelations.builderAlias, oldAlias))
      .run();
    tx.update(approvalRecords)
      .set({ propertyAlias: trimmedNewAlias })
      .where(eq(approvalRecords.propertyAlias, oldAlias))
      .run();
    tx.update(rejections).set({ propertyAlias: trimmedNewAlias }).where(eq(rejections.propertyAlias, oldAlias)).run();
    tx.update(publishHistory)
      .set({ propertyAlias: trimmedNewAlias })
      .where(eq(publishHistory.propertyAlias, oldAlias))
      .run();
    tx.update(publishedEventsCatalog)
      .set({ propertyAlias: trimmedNewAlias })
      .where(eq(publishedEventsCatalog.propertyAlias, oldAlias))
      .run();
    tx.update(catalogEventValidationState)
      .set({ propertyAlias: trimmedNewAlias })
      .where(eq(catalogEventValidationState.propertyAlias, oldAlias))
      .run();
    tx.update(catalogEventValidations)
      .set({ propertyAlias: trimmedNewAlias })
      .where(eq(catalogEventValidations.propertyAlias, oldAlias))
      .run();
    tx.update(propertyValidationSettings)
      .set({ propertyAlias: trimmedNewAlias })
      .where(eq(propertyValidationSettings.propertyAlias, oldAlias))
      .run();
    tx.update(propertyAccess)
      .set({ propertyAlias: trimmedNewAlias })
      .where(eq(propertyAccess.propertyAlias, oldAlias))
      .run();

    // Las tablas de GA4 tienen `onDelete: 'cascade'`: si no se repuntan antes,
    // borrar la fila vieja se lleva el vínculo, las métricas y las alertas.
    // Las conexiones de plataforma y las selecciones de elementos no tienen FK.
    for (const table of [
      ga4PropertyMappings,
      ga4MetricsHourly,
      ga4MetricsBaselines,
      ga4AlertRules,
      ga4AlertHistory,
      ga4MetricsPropertyDaily,
      ga4EventParamsHourly,
      platformConsents,
      elementPicks,
    ]) {
      tx.update(table).set({ propertyAlias: trimmedNewAlias }).where(eq(table.propertyAlias, oldAlias)).run();
    }

    tx.delete(gtmProperties).where(eq(gtmProperties.alias, oldAlias)).run();
  });

  const [renamed] = await db.select().from(gtmProperties).where(eq(gtmProperties.alias, trimmedNewAlias));
  return renamed!;
}
