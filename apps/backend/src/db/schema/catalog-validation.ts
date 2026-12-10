/**
 * Validación en vivo de los eventos publicados del Catálogo («Volver a
 * validar», validación automática y «Corregir»). Ver DATABASE.md, sección
 * «Validación en vivo del Catálogo», y `src/catalog/validation/`.
 *
 * Nada de esto toca GTM: la validación abre el sitio publicado en el
 * navegador de QA y repite las interacciones guardadas del evento. Por eso
 * vive aparte de `published_events_catalog` (que solo se escribe al publicar
 * o revertir, `src/catalog/reconcile.ts`).
 */
import { sqliteTable, text, integer, index } from 'drizzle-orm/sqlite-core';
import { publishedEventsCatalog } from './publishing.js';

/** Frecuencia de la validación automática de una propiedad. Sin fila, se usa el valor por defecto (24 h). */
export const propertyValidationSettings = sqliteTable('property_validation_settings', {
  propertyAlias: text('property_alias').primaryKey(),
  frequencyHours: integer('frequency_hours').notNull().default(24),
  updatedAt: integer('updated_at', { mode: 'timestamp' }).notNull(),
  updatedBy: text('updated_by').notNull(),
});

/**
 * Estado vigente de la validación de cada evento publicado: una fila por fila
 * del catálogo. Se borra junto con la fila del catálogo.
 */
export const catalogEventValidationState = sqliteTable(
  'catalog_event_validation_state',
  {
    catalogEventId: text('catalog_event_id')
      .primaryKey()
      .references(() => publishedEventsCatalog.id, { onDelete: 'cascade' }),
    propertyAlias: text('property_alias').notNull(),
    /** Frecuencia propia del evento. `null` usa la de la propiedad. */
    frequencyHours: integer('frequency_hours'),
    /** Último intento terminado, con cualquier resultado. Es lo que decide si toca otra validación programada. */
    lastAttemptAt: integer('last_attempt_at', { mode: 'timestamp' }),
    /** Último resultado concluyente (pasó o falló) y cuándo terminó. Un intento sin resultado no lo cambia. */
    lastOutcome: text('last_outcome', { enum: ['passed', 'failed'] }),
    lastValidatedAt: integer('last_validated_at', { mode: 'timestamp' }),
    /** Resultado del último intento (cualquiera, también uno sin resultado). */
    lastResultId: text('last_result_id'),
    /** Desde cuándo falla sin interrupción. Se avisa una sola vez por racha de fallos. */
    failingSince: integer('failing_since', { mode: 'timestamp' }),
    failureNotifiedAt: integer('failure_notified_at', { mode: 'timestamp' }),
    /** Último estado que informó el Monitoreo de GA4 para este evento (`ga4/evaluator.ts`). */
    ga4Status: text('ga4_status', { enum: ['normal', 'degradado', 'caido', 'sin_datos'] }),
    ga4StatusAt: integer('ga4_status_at', { mode: 'timestamp' }),
    /** Cuándo empezó la caída vigente en GA4. `null` si GA4 no muestra una caída. */
    ga4DropDetectedAt: integer('ga4_drop_detected_at', { mode: 'timestamp' }),
    /** «Corregir»: se abrió un chat para arreglar el evento. Se limpia al volver a publicarlo o al descartarlo. */
    correctionStartedAt: integer('correction_started_at', { mode: 'timestamp' }),
    correctionStartedBy: text('correction_started_by'),
    /** Huella de la etiqueta y el activador al abrir la corrección (`catalog/config-fingerprint.ts`). */
    correctionBaseline: text('correction_baseline'),
    /** En la cola de validación. Se limpia al terminar o al reiniciar la app. */
    queuedAt: integer('queued_at', { mode: 'timestamp' }),
  },
  (table) => [index('catalog_event_validation_state_property_alias_idx').on(table.propertyAlias)]
);

/** Historial de validaciones de cada evento, con su evidencia. Se conservan las últimas 50 por evento. */
export const catalogEventValidations = sqliteTable(
  'catalog_event_validations',
  {
    id: text('id').primaryKey(),
    catalogEventId: text('catalog_event_id')
      .notNull()
      .references(() => publishedEventsCatalog.id, { onDelete: 'cascade' }),
    propertyAlias: text('property_alias').notNull(),
    trigger: text('trigger', { enum: ['manual', 'scheduled', 'ga4_drop'] }).notNull(),
    /** Quién la pidió. `null` en las automáticas. */
    requestedBy: text('requested_by'),
    startedAt: integer('started_at', { mode: 'timestamp' }).notNull(),
    finishedAt: integer('finished_at', { mode: 'timestamp' }).notNull(),
    /** `unavailable`: no se pudo determinar (sitio caído, bloqueo de bots, evento sin prueba guardada). */
    outcome: text('outcome', { enum: ['passed', 'failed', 'unavailable'] }).notNull(),
    /** Motivo en lenguaje simple, listo para mostrar. */
    reason: text('reason').notNull(),
    checkedVia: text('checked_via', { enum: ['datalayer', 'network', 'both'] }),
    evidence: text('evidence', { mode: 'json' }),
    /** Pasó, pero GA4 mostraba una caída: probablemente fue una falsa alarma. */
    possibleFalseAlarm: integer('possible_false_alarm', { mode: 'boolean' }).notNull().default(false),
  },
  (table) => [
    index('catalog_event_validations_event_finished_idx').on(table.catalogEventId, table.finishedAt),
    index('catalog_event_validations_property_alias_idx').on(table.propertyAlias),
  ]
);
