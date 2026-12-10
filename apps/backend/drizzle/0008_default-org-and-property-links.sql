-- Migración de datos (M1, no de schema): crea la organización "default" y le
-- asigna todas las gtm_properties existentes que todavía no tengan
-- organización — ver el plan de multitenancy. Idempotente a propósito
-- (WHERE NOT EXISTS / IS NULL) para poder correrla más de una vez sin
-- duplicar la organización ni pisar asignaciones ya hechas.
--
-- El "primer usuario que inicia sesión se vincula ahí como admin" NO va acá
-- (todavía no hay usuarios en el momento de la migración) — eso lo resuelve
-- el hook databaseHooks.user.create.after de src/auth/auth.ts, ver
-- src/auth/migrate-default-org.ts.
INSERT INTO organization (id, name, slug, created_at)
SELECT 'org-default', 'Organización por defecto', 'default', cast(unixepoch('subsecond') * 1000 as integer)
WHERE NOT EXISTS (SELECT 1 FROM organization WHERE slug = 'default');
--> statement-breakpoint
UPDATE gtm_properties SET organization_id = 'org-default' WHERE organization_id IS NULL;
