-- Directorio de Relay: solo identificadores opacos. Nunca el correo ni la clave del directorio.
CREATE TABLE IF NOT EXISTS entries (
  lookup TEXT NOT NULL,        -- base64url(HMAC-SHA256(DIRECTORY_PEPPER, correo + "\n" + dirKey))
  origin TEXT NOT NULL,        -- origen https:// del Worker del espacio
  name TEXT NOT NULL,          -- nombre visible del espacio
  updated_at INTEGER NOT NULL, -- segundos desde epoch
  PRIMARY KEY (lookup, origin)
);

-- Límite por IP: contador por minuto.
CREATE TABLE IF NOT EXISTS attempts (
  ip TEXT NOT NULL,
  minute INTEGER NOT NULL,
  n INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (ip, minute)
);
