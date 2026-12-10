-- El producto cambió de nombre (Relay → GTM Tracking Agent). Las tablas de la marca del espacio y del SDK
-- publicado pasan a llamarse `gtm_agent_*`. Migración solo aditiva (docs/SECURITY.md §28): se crean las
-- tablas nuevas y se copian las filas. Las anteriores quedan sin uso y se borran en una versión posterior,
-- cuando ninguna app de la ventana de compatibilidad las lea.

CREATE TABLE gtm_agent_space_meta (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  marker TEXT NOT NULL CHECK (marker = 'gtm-agent-space'),
  -- Identificador aleatorio del espacio (UUID). Sirve de sal del hash del correo.
  space_id TEXT NOT NULL CHECK (length(space_id) = 36),
  -- SHA-256 hexadecimal del correo del organizador con el espacio como sal (ver `space-meta.cjs`). Nunca el correo.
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

INSERT INTO gtm_agent_space_meta (id, marker, space_id, owner_email_hash, name, worker_name, worker_url, worker_version, schema_version, state, step, created_at, updated_at)
SELECT id, 'gtm-agent-space', space_id, owner_email_hash, name, worker_name, worker_url, worker_version, schema_version, state, step, created_at, updated_at
FROM relay_space_meta;

CREATE TABLE gtm_agent_sdk_install (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  -- Versión del SDK (`1.2.5`), tal como la declara su manifiesto.
  version TEXT NOT NULL CHECK (length(version) BETWEEN 5 AND 20),
  -- `bundled`: el SDK que trae la aplicación. `release`: una versión firmada descargada con «Actualizar SDK».
  source TEXT NOT NULL CHECK (source IN ('bundled', 'release')),
  -- SHA-256 hexadecimal de `sdk-manifest.json` tal como se publicó.
  manifest_sha256 TEXT NOT NULL CHECK (length(manifest_sha256) = 64),
  installed_at INTEGER NOT NULL
);

INSERT INTO gtm_agent_sdk_install (id, version, source, manifest_sha256, installed_at)
SELECT id, version, source, manifest_sha256, installed_at FROM relay_sdk_install;
