-- Dónde vive este espacio en Cloudflare, para actualizarlo desde cualquier
-- computador donde quien organiza tenga su sesión de Relay y de Wrangler.
-- Solo datos que ubican los recursos, ninguno secreto: el id de la cuenta de
-- Cloudflare, el nombre del Worker y el nombre e id de la base D1. Sin ellos
-- no se puede publicar nada: hace falta además una sesión de Wrangler con
-- acceso a esa cuenta. Una sola fila; solo quien organiza la lee o la escribe.
CREATE TABLE space_location (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  cloudflare_account_id TEXT NOT NULL,
  worker_name TEXT NOT NULL,
  database_name TEXT NOT NULL,
  database_id TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  updated_by TEXT NOT NULL
);
