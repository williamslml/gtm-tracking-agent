-- Historial de chat privado de cada integrante, cifrado de punta a punta. El
-- escritorio cifra cada conversación con una clave de datos que solo conoce la
-- persona; aquí solo llegan la clave envuelta y textos cifrados. Nadie más del
-- espacio, ni quien organiza, ni Cloudflare puede leerlos.
PRAGMA foreign_keys = ON;

-- Clave de datos del historial, envuelta (AES-256-GCM) con una clave que el
-- escritorio deriva de la contraseña. Una por integrante.
CREATE TABLE member_keys (
  member_id TEXT PRIMARY KEY REFERENCES members(id),
  wrapped_key TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

-- Una fila por conversación. `updated_at` es la marca del equipo (milisegundos)
-- y decide qué versión gana; `synced_at` es el cursor del servicio, creciente
-- por integrante, para pedir solo lo que cambió. Una eliminación deja la fila
-- con `deleted = 1` y sin contenido para que los demás equipos la apliquen.
CREATE TABLE private_chats (
  member_id TEXT NOT NULL REFERENCES members(id),
  conversation_id TEXT NOT NULL,
  ciphertext TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted INTEGER NOT NULL DEFAULT 0,
  synced_at INTEGER NOT NULL,
  PRIMARY KEY (member_id, conversation_id)
);
CREATE INDEX private_chats_synced_idx ON private_chats(member_id, synced_at);
