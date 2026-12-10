-- Cuentas con correo y contraseña. La contraseña nunca llega al servicio: el
-- escritorio deriva una clave por espacio y aquí solo se guarda
-- HMAC-SHA256(PASSWORD_PEPPER, clave) en base64url.
PRAGMA foreign_keys = ON;

CREATE TABLE member_credentials (
  member_id TEXT PRIMARY KEY REFERENCES members(id),
  verifier TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

-- Fallos seguidos de inicio de sesión por correo, exista o no como integrante,
-- para que el bloqueo no delate qué correos tienen cuenta. Se identifica con
-- HMAC-SHA256(PASSWORD_PEPPER, correo normalizado) en base64url: no queda el correo.
CREATE TABLE login_failures (
  email_hash TEXT PRIMARY KEY,
  failed INTEGER NOT NULL DEFAULT 0,
  locked_until INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);
CREATE INDEX login_failures_updated_idx ON login_failures(updated_at);

-- Enlaces para restablecer la contraseña, creados por quien organiza. Solo se
-- guarda el hash del token. `used_device` permite repetir la respuesta al mismo
-- dispositivo si se perdió, sin que otro reutilice el enlace.
CREATE TABLE password_resets (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  member_id TEXT NOT NULL REFERENCES members(id),
  created_by TEXT NOT NULL REFERENCES members(id),
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  used_at INTEGER,
  used_device TEXT
);
CREATE INDEX password_resets_open_idx ON password_resets(member_id, expires_at) WHERE used_at IS NULL;

-- Intentos de inicio de sesión por dirección IP y minuto.
CREATE TABLE login_attempts (
  ip TEXT NOT NULL,
  minute INTEGER NOT NULL,
  n INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (ip, minute)
);
CREATE INDEX login_attempts_minute_idx ON login_attempts(minute);
