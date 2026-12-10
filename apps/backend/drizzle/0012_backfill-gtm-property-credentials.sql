-- Migración de datos (Login con Google + OAuth self-service de GTM, no de
-- schema): toda gtm_properties existente recibe sus dos filas
-- gtm_property_credentials (kind='agent' y kind='publish', ambas
-- source='service_account') — el comportamiento actual (Service Account
-- compartida) queda explícito y resoluble para src/gtm/credentials.ts desde
-- el día uno, sin ninguna propiedad huérfana. Idempotente (WHERE NOT
-- EXISTS), mismo patrón que 0008_default-org-and-property-links.sql.
INSERT INTO gtm_property_credentials (id, property_alias, kind, source, linked_at)
SELECT lower(hex(randomblob(16))), gp.alias, 'agent', 'service_account', cast(unixepoch('subsecond') * 1000 as integer)
FROM gtm_properties gp
WHERE NOT EXISTS (
  SELECT 1 FROM gtm_property_credentials gpc WHERE gpc.property_alias = gp.alias AND gpc.kind = 'agent'
);
--> statement-breakpoint
INSERT INTO gtm_property_credentials (id, property_alias, kind, source, linked_at)
SELECT lower(hex(randomblob(16))), gp.alias, 'publish', 'service_account', cast(unixepoch('subsecond') * 1000 as integer)
FROM gtm_properties gp
WHERE NOT EXISTS (
  SELECT 1 FROM gtm_property_credentials gpc WHERE gpc.property_alias = gp.alias AND gpc.kind = 'publish'
);
