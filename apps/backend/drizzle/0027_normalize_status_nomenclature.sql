-- Migración de datos (normalización de nomenclatura de estados, no de
-- esquema): los enums de Drizzle no generan constraints en SQLite (las
-- columnas son TEXT), así que el único cambio real es reescribir los
-- valores antiguos de modo que que los registros existentes usen la
-- nomenclatura única que hoy conoce todo el código. Los valores nuevos:
--   qa_status  : pending | approved | in_review | paused
--   status     : active  | paused  | in_review | rolled_back
-- ("Rechazado" no aparece acá: nunca fue un valor guardado en ninguna de
-- estas columnas — la bitácora rejections no tiene columna de estado).
-- Idempotente (los WHERE solo matchean los valores antiguos que queden).
UPDATE pending_items SET qa_status = 'approved' WHERE qa_status = 'pass';
--> statement-breakpoint
UPDATE pending_items SET qa_status = 'in_review' WHERE qa_status = 'needs_review';
--> statement-breakpoint
UPDATE published_events_catalog SET status = 'active' WHERE status = 'live';
--> statement-breakpoint
UPDATE published_events_catalog SET status = 'in_review' WHERE status = 'needs_review';