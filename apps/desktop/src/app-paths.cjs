// Carpetas de datos de la app y su paso desde el nombre anterior («Relay»).
// Se usa desde el proceso principal y desde los scripts de desarrollo, antes de abrir nada.
const { existsSync, renameSync } = require('node:fs');
const os = require('node:os');
const path = require('node:path');

/** `%LOCALAPPDATA%`. Electron no entrega esta ruta con `app.getPath` en Windows, así que sale del entorno. */
const localAppDataRoot = () => process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');

const APP_FOLDER = 'GTM Tracking Agent';
const LEGACY_FOLDER = 'Relay';
const DATABASE_FILE = 'data.sqlite';
const LEGACY_DATABASE_FILE = 'relay.sqlite';

/**
 * Carpeta de la app dentro de `root` (Local o Roaming). Si solo existe la del nombre anterior, se
 * renombra: así se conservan la sesión, los espacios y las llaves (en Roaming está el archivo con el
 * que Windows protege lo cifrado con safeStorage). Si no se puede renombrar (por ejemplo, porque otra
 * copia de la app la tiene abierta), se sigue usando la anterior y no se pierde nada.
 */
function resolveAppFolder(root, { fs = { existsSync, renameSync } } = {}) {
  const current = path.join(root, APP_FOLDER);
  const legacy = path.join(root, LEGACY_FOLDER);
  if (fs.existsSync(current) || !fs.existsSync(legacy)) return current;
  try {
    fs.renameSync(legacy, current);
    return current;
  } catch {
    return legacy;
  }
}

/** La base local se llamaba `relay.sqlite`; se renombra junto con sus archivos `-wal` y `-shm`. */
function migrateLegacyDatabase(directory, { fs = { existsSync, renameSync } } = {}) {
  const current = path.join(directory, DATABASE_FILE);
  const legacy = path.join(directory, LEGACY_DATABASE_FILE);
  if (fs.existsSync(current) || !fs.existsSync(legacy)) return current;
  try {
    for (const suffix of ['-wal', '-shm', '']) {
      if (fs.existsSync(`${legacy}${suffix}`)) fs.renameSync(`${legacy}${suffix}`, `${current}${suffix}`);
    }
    return current;
  } catch {
    return legacy;
  }
}

/** Carpeta local de datos (`GTM_AGENT_DATA_DIR` o `%LOCALAPPDATA%\GTM Tracking Agent`), ya migrada. */
function localDataDirectory(localAppData = localAppDataRoot()) {
  const directory = process.env.GTM_AGENT_DATA_DIR ?? resolveAppFolder(localAppData);
  if (existsSync(directory)) migrateLegacyDatabase(directory);
  return directory;
}

module.exports = { localAppDataRoot, APP_FOLDER, LEGACY_FOLDER, DATABASE_FILE, LEGACY_DATABASE_FILE, resolveAppFolder, migrateLegacyDatabase, localDataDirectory };
