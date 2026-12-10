-- Búsquedas sin resultado por correo, para frenar a quien prueba contraseñas.
-- Se identifica el correo con un HMAC (nunca en claro) y vale igual exista o no.
CREATE TABLE IF NOT EXISTS lookup_failures (
  email_hash TEXT PRIMARY KEY,   -- base64url(HMAC-SHA256(DIRECTORY_PEPPER, "lookup-email:" + correo))
  failed INTEGER NOT NULL DEFAULT 0,
  locked_until INTEGER NOT NULL DEFAULT 0, -- segundos desde epoch
  updated_at INTEGER NOT NULL
);
