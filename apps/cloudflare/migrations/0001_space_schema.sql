-- Esquema de un espacio: cada despliegue Worker + D1 representa exactamente uno.
PRAGMA foreign_keys = ON;

CREATE TABLE space (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  created_at INTEGER NOT NULL
);

CREATE TABLE members (
  id TEXT PRIMARY KEY,
  -- Normalizado en minúsculas. Sale de la invitación (o del alta del organizador).
  email TEXT NOT NULL UNIQUE,
  display_name TEXT,
  role TEXT NOT NULL CHECK (role IN ('owner', 'member')),
  can_publish INTEGER NOT NULL DEFAULT 0 CHECK (can_publish IN (0, 1)),
  status TEXT NOT NULL CHECK (status IN ('active', 'revoked')),
  joined_at INTEGER NOT NULL,
  revoked_at INTEGER,
  CHECK (role <> 'owner' OR (can_publish = 1 AND status = 'active'))
);
CREATE UNIQUE INDEX members_single_owner_idx ON members(role) WHERE role = 'owner';

-- Un dispositivo se identifica con la huella (RFC 7638) de su clave pública P-256.
CREATE TABLE devices (
  id TEXT PRIMARY KEY,
  member_id TEXT NOT NULL REFERENCES members(id),
  created_at INTEGER NOT NULL,
  revoked_at INTEGER
);
CREATE INDEX devices_member_idx ON devices(member_id, revoked_at);

-- Solo se guarda el hash del token. `accepted_device` permite reintentar un alta
-- cuya respuesta se perdió, sin que otro dispositivo pueda reutilizar el enlace.
CREATE TABLE invitations (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  email TEXT NOT NULL,
  created_by TEXT NOT NULL REFERENCES members(id),
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  accepted_at INTEGER,
  accepted_device TEXT,
  revoked_at INTEGER
);
CREATE INDEX invitations_open_idx ON invitations(email, expires_at)
  WHERE accepted_at IS NULL AND revoked_at IS NULL;

-- Identificadores de pruebas ya usadas. Sin clave foránea: el alta registra la
-- prueba en la misma transacción que crea el dispositivo.
CREATE TABLE proof_replays (
  device_id TEXT NOT NULL,
  proof_id TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  PRIMARY KEY (device_id, proof_id)
);
CREATE INDEX proof_replays_expiry_idx ON proof_replays(expires_at);

CREATE TABLE shared_documents (
  collection TEXT NOT NULL CHECK (collection IN ('settings', 'pending-items', 'event-contracts', 'alerts', 'catalog')),
  record_id TEXT NOT NULL,
  version INTEGER NOT NULL CHECK (version > 0),
  payload TEXT NOT NULL CHECK (length(payload) <= 262144),
  updated_at INTEGER NOT NULL,
  updated_by TEXT NOT NULL REFERENCES members(id),
  deleted_at INTEGER,
  PRIMARY KEY (collection, record_id)
);

-- Cursor de sincronización: una fila por documento con una secuencia creciente.
-- AUTOINCREMENT nunca reutiliza valores, así que reemplazar la fila avanza el
-- cursor sin acumular historial ni necesitar una política de retención.
CREATE TABLE sync_changes (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT,
  collection TEXT NOT NULL,
  record_id TEXT NOT NULL,
  UNIQUE (collection, record_id)
);
CREATE INDEX sync_changes_cursor_idx ON sync_changes(collection, sequence);

CREATE TRIGGER shared_documents_sync_insert AFTER INSERT ON shared_documents
BEGIN
  DELETE FROM sync_changes WHERE collection = NEW.collection AND record_id = NEW.record_id;
  INSERT INTO sync_changes (collection, record_id) VALUES (NEW.collection, NEW.record_id);
END;

CREATE TRIGGER shared_documents_sync_update AFTER UPDATE ON shared_documents
BEGIN
  DELETE FROM sync_changes WHERE collection = NEW.collection AND record_id = NEW.record_id;
  INSERT INTO sync_changes (collection, record_id) VALUES (NEW.collection, NEW.record_id);
END;

-- Respuesta de cada cambio confirmado, para que un reintento idéntico no lo repita.
CREATE TABLE sync_operations (
  member_id TEXT NOT NULL REFERENCES members(id),
  operation_id TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  result_version INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (member_id, operation_id)
);

-- Constancia de un clic humano para publicar exactamente una versión concreta.
CREATE TABLE approvals (
  id TEXT PRIMARY KEY,
  member_id TEXT NOT NULL REFERENCES members(id),
  device_id TEXT NOT NULL REFERENCES devices(id),
  container_id TEXT NOT NULL,
  version_id TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  consumed_at INTEGER,
  revoked_at INTEGER
);
CREATE INDEX approvals_member_idx ON approvals(member_id, consumed_at, revoked_at);

CREATE TABLE audit_events (
  id TEXT PRIMARY KEY,
  actor_member_id TEXT NOT NULL,
  actor_device_id TEXT NOT NULL,
  action TEXT NOT NULL,
  details TEXT NOT NULL CHECK (length(details) <= 4096),
  created_at INTEGER NOT NULL
);
CREATE INDEX audit_events_created_idx ON audit_events(created_at DESC);
