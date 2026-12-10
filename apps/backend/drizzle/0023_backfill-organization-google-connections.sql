-- Migración de datos (conexión de Google por organización, no de esquema):
-- cada organización que HOY tiene alguna propiedad con
-- granted_via_account_id hereda esa cuenta como SU conexión, para que
-- ninguna instalación real pierda el acceso en silencio al pasar al modelo
-- por-organización. Se elige la cuenta usada más recientemente entre las
-- propiedades de esa organización (`max(a.updated_at)`; SQLite garantiza que
-- las columnas "sueltas" del SELECT salen de la fila que ganó ese max — es
-- comportamiento documentado del motor, no una casualidad).
--
-- Desempate por identidad de Google (control de duplicados,
-- organization_google_connections_google_account_uidx): si la MISMA cuenta
-- real quedó "candidata" de 2+ organizaciones —justo el acoplamiento que
-- este rediseño elimina—, gana la organización con más propiedades
-- conectadas, y a igualdad el organization_id menor (determinístico y
-- reproducible). Las demás quedan SIN fila de conexión, con sus propiedades
-- intactas y funcionando en GTM: no se revoca ni se desconecta nada acá. Lo
-- único que pierden es saber con qué credencial revocar más adelante, hasta
-- que su admin conecte la cuenta de Google de ESA organización — que es
-- exactamente la acción que este rediseño existe para pedir.
--
-- Idempotente (WHERE NOT EXISTS), mismo patrón que
-- 0012_backfill-gtm-property-credentials.sql.
CREATE TEMPORARY TABLE _backfill_org_google AS
SELECT gp.organization_id                                          AS organization_id,
       a.id                                                        AS account_id,
       a.account_id                                                AS google_account_id,
       a.user_id                                                   AS connected_by_user_id,
       max(a.updated_at)                                           AS connected_at,
       sum(CASE WHEN gp.disconnected_at IS NULL THEN 1 ELSE 0 END) AS connected_count
FROM gtm_properties gp
JOIN account a ON a.id = gp.granted_via_account_id
WHERE gp.organization_id IS NOT NULL
GROUP BY gp.organization_id;
--> statement-breakpoint
INSERT INTO organization_google_connections (organization_id, account_id, google_account_id, connected_by_user_id, connected_at)
SELECT b.organization_id, b.account_id, b.google_account_id, b.connected_by_user_id, b.connected_at
FROM _backfill_org_google b
WHERE NOT EXISTS (SELECT 1 FROM organization_google_connections c WHERE c.organization_id = b.organization_id)
  AND b.rowid = (
    SELECT b2.rowid FROM _backfill_org_google b2
    WHERE b2.google_account_id = b.google_account_id
    ORDER BY b2.connected_count DESC, b2.organization_id ASC
    LIMIT 1
  );
--> statement-breakpoint
DROP TABLE _backfill_org_google;
