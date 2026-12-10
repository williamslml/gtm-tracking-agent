-- Búsquedas sin resultado por correo e IP: desde el 5.º fallo seguido, esa IP espera
-- 30 s que se duplican hasta 64 min. Quien prueba contraseñas desde otra red no deja
-- fuera a la persona. Nunca el correo ni la IP en claro:
--   email_hash = base64url(HMAC-SHA256(DIRECTORY_PEPPER, "lookup-email:" + correo))
--   ip_hash    = base64url(HMAC-SHA256(DIRECTORY_PEPPER, "lookup-ip:" + IP))
CREATE TABLE IF NOT EXISTS lookup_ip_failures (
  email_hash TEXT NOT NULL,
  ip_hash TEXT NOT NULL,
  failed INTEGER NOT NULL DEFAULT 0,
  locked_until INTEGER NOT NULL DEFAULT 0, -- segundos desde epoch
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (email_hash, ip_hash)
);
CREATE INDEX IF NOT EXISTS lookup_ip_failures_updated_idx ON lookup_ip_failures(updated_at);

-- `lookup_failures` pasa a ser el tope por correo desde cualquier IP: desde el 20.º
-- fallo, 60 s que se duplican y nunca más de 15 min. Ningún bloqueo anterior dura más.
UPDATE lookup_failures SET locked_until = MIN(locked_until, CAST(strftime('%s', 'now') AS INTEGER) + 900)
  WHERE locked_until > 0;

-- `attempts.ip` guarda desde ahora ip_hash. Se borran los contadores con la IP en
-- claro (duran un minuto).
DELETE FROM attempts;
