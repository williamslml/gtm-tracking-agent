/**
 * Aprobación, rechazos, historial de publicación y catálogo de eventos publicados.
 */
import { sqliteTable, text, integer, index } from 'drizzle-orm/sqlite-core';

/**
 * La fuente de verdad que gtm_publish_version/gtm_rollback_to_version
 * verifican server-side antes de ejecutar nada (ver CLAUDE.md, regla no
 * negociable, y src/approval/store.ts). `usedAt` lo vuelve de un solo uso:
 * un approvalRecordId ya consumido nunca vuelve a autorizar una publicación,
 * ni siquiera de la misma versión.
 */
export const approvalRecords = sqliteTable('approval_records', {
  id: text('id').primaryKey(),
  propertyAlias: text('property_alias').notNull(),
  action: text('action', { enum: ['publish', 'rollback'] }).notNull(),
  containerVersionId: text('container_version_id').notNull(),
  approvedBy: text('approved_by').notNull(),
  approvedAt: integer('approved_at', { mode: 'timestamp' }).notNull(),
  usedAt: integer('used_at', { mode: 'timestamp' }),
});

/**
 * "Rechazar/pedir ajustes" en el Panel de aprobación (REQUIREMENTS.md "④")
 * — deliberadamente NO vive en `approval_records`: esa tabla es la fuente
 * de verdad que gtm_publish_version/gtm_rollback_to_version verifican
 * server-side (regla no negociable, ver CLAUDE.md/security-review), y un
 * rechazo no autoriza ninguna acción real — mezclarlo ahí sería complicar
 * sin necesidad la tabla más sensible del proyecto. Es solo bitácora: no
 * dispara ninguna llamada a GTM, el workspace acumulado sigue como está.
 */
export const rejections = sqliteTable(
  'rejections',
  {
    id: text('id').primaryKey(),
    propertyAlias: text('property_alias').notNull(),
    workspaceId: text('workspace_id').notNull(),
    rejectedBy: text('rejected_by').notNull(),
    rejectedAt: integer('rejected_at', { mode: 'timestamp' }).notNull(),
    note: text('note'),
  },
  // Gap real cerrado en auditoría: listRejections() filtra por propertyAlias en cada carga del Panel de aprobación.
  (table) => [index('rejections_property_alias_idx').on(table.propertyAlias)]
);

export const publishHistory = sqliteTable(
  'publish_history',
  {
    id: text('id').primaryKey(),
    propertyAlias: text('property_alias').notNull(),
    containerVersionId: text('container_version_id').notNull(),
    publishedAt: integer('published_at', { mode: 'timestamp' }).notNull(),
    approvedBy: text('approved_by').notNull(),
    isRollback: integer('is_rollback', { mode: 'boolean' }).notNull().default(false),
    rolledBackFromVersionId: text('rolled_back_from_version_id'),
    // Borrado real con plazo de 30 días, cancelable — nunca se borra la fila
    // vigente (src/rollback/publish-history-deletion.ts). Mismo mecanismo
    // que organization_deletion_requests/gtm_properties.disconnected_at.
    deletedAt: integer('deleted_at', { mode: 'timestamp' }),
  },
  // Gap real cerrado en auditoría: GET /api/properties/:alias/publish-history filtra por propertyAlias en cada carga del Historial.
  (table) => [index('publish_history_property_alias_idx').on(table.propertyAlias)]
);

export const publishedEventsCatalog = sqliteTable(
  'published_events_catalog',
  {
    id: text('id').primaryKey(),
    propertyAlias: text('property_alias').notNull(),
    eventName: text('event_name').notNull(),
    tagName: text('tag_name').notNull(),
    tagType: text('tag_type'),
    triggerName: text('trigger_name').notNull(),
    triggerType: text('trigger_type'),
    triggerCondition: text('trigger_condition').notNull(),
    triggerConditionDetail: text('trigger_condition_detail'),
    parameters: text('parameters', { mode: 'json' }).notNull(),
    status: text('status', { enum: ['active', 'rolled_back'] }).notNull(),
    containerVersionId: text('container_version_id').notNull(),
    publishedAt: integer('published_at', { mode: 'timestamp' }).notNull(),
    approvedBy: text('approved_by').notNull(),
    qaEvidenceUrl: text('qa_evidence_url'),
    // Huella de la etiqueta y el activador en la versión publicada
    // (`catalog/config-fingerprint.ts`). Cambia solo si se editó alguno de los
    // dos: es lo que distingue una corrección publicada de otra publicación
    // cualquiera de la misma propiedad. Null en filas anteriores a la columna.
    configFingerprint: text('config_fingerprint'),
  },
  // Gap real cerrado en auditoría: la tabla que más crece de todas (un evento
  // por tag publicado, para siempre) — queryFilteredCatalog()/reconcileAfterPublish()
  // (src/catalog/) filtran por propertyAlias en cada carga del Catálogo y en
  // cada publicación. Sin índice, es el table scan más caro de toda la app.
  (table) => [index('published_events_catalog_property_alias_idx').on(table.propertyAlias)]
);
