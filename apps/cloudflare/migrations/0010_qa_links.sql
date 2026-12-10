-- Enlaces de QA manual (`?tracker_qa=`) y selección visual (`?tracker_pick=`) en escritorio
-- (docs/ARCHITECTURE.md 7.9 y 7.10, docs/SECURITY.md §30). El backend local firma
-- cada enlace con una clave Ed25519 propia del equipo; el Worker del espacio guarda solo la clave pública, verifica
-- en público (`POST /qa/verify`) y recibe la selección del panel del SDK (`POST /qa/picks/:id`). Aditiva: el
-- Worker anterior no usa estas tablas.

-- Clave pública de firma de QA de un equipo. La registra el escritorio con su dispositivo (`PUT /v1/qa/keys`).
-- Solo vale mientras la persona y ese dispositivo sigan activos (se comprueba al verificar).
CREATE TABLE gtm_agent_qa_keys (
  -- base64url de los primeros 16 bytes del SHA-256 de la clave pública cruda.
  key_id TEXT PRIMARY KEY CHECK (length(key_id) = 22),
  member_id TEXT NOT NULL REFERENCES members(id),
  device_id TEXT NOT NULL REFERENCES devices(id),
  -- Clave pública Ed25519 cruda (32 bytes) en base64url. No es secreta.
  public_key TEXT NOT NULL CHECK (length(public_key) = 43),
  created_at INTEGER NOT NULL
);
CREATE INDEX gtm_agent_qa_keys_member_idx ON gtm_agent_qa_keys(member_id, created_at);

-- Selección visual que envió el panel del SDK, a la espera de que el backend local la lea
-- (`GET /qa/picks/:id`, firmado con la clave que creó el enlace). Solo se guarda el primer envío.
CREATE TABLE gtm_agent_qa_picks (
  -- El `id` del enlace firmado (UUID del backend local).
  id TEXT PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 64),
  key_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'fulfilled')),
  -- JSON del resultado (64 KB como máximo).
  result TEXT CHECK (result IS NULL OR length(result) <= 65536),
  -- Captura en base64, sin el prefijo `data:`; se descarta si pasa del tope.
  screenshot TEXT CHECK (screenshot IS NULL OR length(screenshot) <= 1900000),
  created_at INTEGER NOT NULL,
  -- Hasta cuándo se conserva la fila (segundos). Las vencidas se borran al escribir.
  expires_at INTEGER NOT NULL,
  fulfilled_at INTEGER
);
CREATE INDEX gtm_agent_qa_picks_expires_idx ON gtm_agent_qa_picks(expires_at);
