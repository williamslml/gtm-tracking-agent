-- Versión del SDK de tracking (`window.tracker`) que sirve este espacio desde su propio
-- Worker (assets estáticos bajo /sdk/v1/, ver docs/ARCHITECTURE.md 7.7). Aditiva: el Worker
-- anterior no la usa. La escribe el escritorio de quien organiza (apps/desktop/src/sdk-assets.cjs)
-- solo después de publicar el Worker y comprobar que sirve esa versión; el Worker solo la lee
-- (`GET /v1/version`, campo `sdk`). Nada secreto.
CREATE TABLE relay_sdk_install (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  -- Versión del SDK (`1.2.5`), tal como la declara su manifiesto.
  version TEXT NOT NULL CHECK (length(version) BETWEEN 5 AND 20),
  -- `bundled`: el SDK que trae la aplicación. `release`: una versión firmada descargada con «Actualizar SDK».
  source TEXT NOT NULL CHECK (source IN ('bundled', 'release')),
  -- SHA-256 hexadecimal de `sdk-manifest.json` tal como se publicó.
  manifest_sha256 TEXT NOT NULL CHECK (length(manifest_sha256) = 64),
  installed_at INTEGER NOT NULL
);
