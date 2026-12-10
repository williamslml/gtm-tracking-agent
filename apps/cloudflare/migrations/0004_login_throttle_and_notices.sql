-- Bloqueo de inicio de sesión por correo e IP, tope por correo y avisos de la cuenta.
-- Ninguna tabla guarda el correo ni la IP: solo HMAC-SHA256(PASSWORD_PEPPER, …) en base64url.
PRAGMA foreign_keys = ON;

-- Fallos seguidos de un correo desde una IP. Desde el 5.º, bloqueo de 30 s que se
-- duplica hasta 64 min, solo para esa IP: quien prueba contraseñas desde otra red no
-- deja fuera a la persona. `email_hash` = HMAC("login-email:" + correo),
-- `ip_hash` = HMAC("login-ip:" + IP).
CREATE TABLE login_ip_failures (
  email_hash TEXT NOT NULL,
  ip_hash TEXT NOT NULL,
  failed INTEGER NOT NULL DEFAULT 0,
  locked_until INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (email_hash, ip_hash)
);
CREATE INDEX login_ip_failures_updated_idx ON login_ip_failures(updated_at);

-- `login_failures` pasa a ser el tope por correo desde cualquier IP: desde el 20.º
-- fallo, bloqueo de 60 s que se duplica hasta 15 min como máximo. Ningún bloqueo
-- anterior dura más que eso.
UPDATE login_failures SET locked_until = MIN(locked_until, CAST(strftime('%s', 'now') AS INTEGER) + 900)
  WHERE locked_until > 0;

-- `login_attempts.ip` guarda desde ahora HMAC("login-ip:" + IP), como `ip_hash`. Se borran los contadores
-- con la IP en claro (duran un minuto).
DELETE FROM login_attempts;

-- Avisos para la persona: su contraseña de este espacio se cambió con un enlace
-- de quien organiza, o una invitación nueva la reemplazó. Se muestran al volver a
-- entrar; `device_id` es el dispositivo que lo hizo, que no necesita el aviso.
CREATE TABLE account_notices (
  id TEXT PRIMARY KEY,
  member_id TEXT NOT NULL REFERENCES members(id),
  kind TEXT NOT NULL CHECK (kind IN ('password_reset', 'reinvited')),
  actor_member_id TEXT NOT NULL,
  device_id TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX account_notices_member_idx ON account_notices(member_id, created_at DESC);
