const { createHash, randomBytes } = require('node:crypto');
const { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } = require('node:fs');
const path = require('node:path');
const { normalizeWorkerOrigin } = require('./space-url.cjs');

/**
 * Lista local de espacios por cuenta (`accountId`). Solo guarda cómo llegar a
 * cada espacio: el acceso real lo decide su Worker en cada solicitud.
 */
function createSpaceDirectory({ dataDirectory }) {
  const sha256Hex = (value) => createHash('sha256').update(value, 'utf8').digest('hex');

  function location(accountId) {
    if (typeof accountId !== 'string' || !accountId || accountId.length > 128) throw new Error('Identidad inválida.');
    return path.join(dataDirectory, 'identities', sha256Hex(accountId), 'spaces.json');
  }

  function list(accountId) {
    let value;
    try {
      value = JSON.parse(readFileSync(location(accountId), 'utf8'));
    } catch (error) {
      if (error.code === 'ENOENT') return [];
      throw new Error('No se pudo leer la lista de espacios.');
    }
    if (!Array.isArray(value)) throw new Error('No se pudo leer la lista de espacios.');
    return value.filter((item) => item && typeof item.key === 'string' && typeof item.workerUrl === 'string' &&
      typeof item.name === 'string' && (item.role === 'owner' || item.role === 'member'));
  }

  function write(accountId, spaces) {
    const file = location(accountId);
    mkdirSync(path.dirname(file), { recursive: true });
    const temporary = `${file}.${randomBytes(8).toString('hex')}.tmp`;
    try {
      writeFileSync(temporary, JSON.stringify(spaces, null, 2), { encoding: 'utf8', mode: 0o600 });
      renameSync(temporary, file);
    } finally {
      try { unlinkSync(temporary); } catch { /* Ya se movió o no llegó a crearse. */ }
    }
  }

  function save(accountId, { workerUrl, name, role }) {
    const origin = normalizeWorkerOrigin(workerUrl);
    const key = sha256Hex(origin);
    const spaces = list(accountId);
    const previous = spaces.find((space) => space.key === key);
    const reference = {
      key,
      workerUrl: origin,
      name: String(name).slice(0, 80),
      role: role === 'owner' ? 'owner' : 'member',
      joinedAt: previous?.joinedAt ?? Date.now(),
    };
    write(accountId, previous ? spaces.map((space) => (space.key === key ? reference : space)) : [...spaces, reference]);
    return reference;
  }

  const find = (accountId, key) => list(accountId).find((space) => space.key === key) ?? null;
  const remove = (accountId, key) => write(accountId, list(accountId).filter((space) => space.key !== key));

  /** Al cerrar sesión: la lista se vuelve a armar al iniciarla. */
  function clear(accountId) {
    try { unlinkSync(location(accountId)); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }

  return Object.freeze({ list, find, save, remove, clear });
}

module.exports = { createSpaceDirectory };
