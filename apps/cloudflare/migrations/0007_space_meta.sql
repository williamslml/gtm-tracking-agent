-- Marca y estado de creación del espacio, para que Relay lo reconozca en la cuenta
-- de Cloudflare sin adivinar por el nombre (ver docs/DATABASE.md, `relay_space_meta`).
-- Aditiva: el Worker anterior no la usa. La escribe el organizador al crear el espacio
-- (apps/desktop/src/space-provisioner.cjs) y el Worker solo la lee, sin secretos.
CREATE TABLE relay_space_meta (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  marker TEXT NOT NULL CHECK (marker = 'relay-space'),
  -- Identificador aleatorio del espacio (UUID). Sirve de sal del hash del correo.
  space_id TEXT NOT NULL CHECK (length(space_id) = 36),
  -- SHA-256 hexadecimal de `relay-owner-v1:<space_id>:<correo del organizador>`. Nunca el correo.
  -- No se expone en ninguna ruta: solo lo lee quien tiene la sesión de Cloudflare de la cuenta.
  owner_email_hash TEXT NOT NULL CHECK (length(owner_email_hash) = 64),
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  worker_name TEXT NOT NULL,
  -- Se completa al publicar el Worker.
  worker_url TEXT,
  worker_version INTEGER NOT NULL,
  schema_version INTEGER NOT NULL,
  -- `creating` (faltan pasos), `awaiting_setup` (listo para el alta del organizador) o `ready`.
  state TEXT NOT NULL CHECK (state IN ('creating', 'awaiting_setup', 'ready')),
  -- Último paso de creación confirmado.
  step TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
