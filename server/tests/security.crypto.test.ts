/** Cifrado de las credenciales de Stape con una clave propia del equipo. */
import { readFile, readdir } from 'node:fs/promises';
import { mkdtempSync, unlinkSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { decrypt, encrypt, setAsideKey, setKeyProtectorForTests } from '../src/lib/crypto.js';
import { dataDir, dataPath } from '../src/lib/data-dir.js';

const secret = 'token-de-prueba-abcdef1234567890';
const plain = { protect: async (value: Buffer) => value, unprotect: async (value: Buffer) => value };

describe('encrypt/decrypt', () => {
  it('recupera el texto original', async () => {
    expect(await decrypt(await encrypt(secret))).toBe(secret);
  });

  it('nunca guarda el texto plano dentro del payload cifrado', async () => {
    const payload = await encrypt(secret);
    expect(payload).not.toContain(secret);
    expect(payload).not.toContain(Buffer.from(secret).toString('base64'));
  });

  it('produce un payload distinto cada vez (IV aleatorio)', async () => {
    expect(await encrypt(secret)).not.toBe(await encrypt(secret));
  });

  it('rechaza un authTag manipulado', async () => {
    const [iv, , ciphertext] = (await encrypt('secreto')).split(':');
    const tampered = [iv, Buffer.alloc(16, 0).toString('base64'), ciphertext].join(':');
    await expect(decrypt(tampered)).rejects.toMatchObject({ code: 'CREDENTIALS_UNREADABLE' });
  });

  it('rechaza un texto cifrado manipulado o con otra forma', async () => {
    const [iv, tag] = (await encrypt('secreto')).split(':');
    await expect(decrypt([iv, tag, Buffer.from('otro').toString('base64')].join(':'))).rejects.toMatchObject({
      code: 'CREDENTIALS_UNREADABLE',
    });
    await expect(decrypt('texto-suelto')).rejects.toMatchObject({ code: 'CREDENTIALS_UNREADABLE' });
    await expect(decrypt([iv, Buffer.alloc(4).toString('base64'), 'AAAA'].join(':'))).rejects.toMatchObject({
      code: 'CREDENTIALS_UNREADABLE',
    });
  });
});

describe('clave del equipo', () => {
  it('se guarda protegida, una sola vez, y sirve al volver a abrir', async () => {
    const mask = (value: Buffer) => Buffer.from(value.map((byte) => byte ^ 0x5a));
    const seen: Buffer[] = [];
    const protector = {
      protect: async (value: Buffer) => (seen.push(value), mask(value)),
      unprotect: async (value: Buffer) => mask(value),
    };
    setKeyProtectorForTests(protector);
    const payloads = await Promise.all([encrypt('uno'), encrypt('dos')]);
    expect(seen).toHaveLength(1);
    expect(await readFile(dataPath('credentials.key'), 'utf8')).toBe(mask(seen[0]!).toString('base64'));

    setKeyProtectorForTests(protector);
    expect(await Promise.all(payloads.map(decrypt))).toEqual(['uno', 'dos']);
    expect(seen).toHaveLength(1);
  });

  it('una clave ilegible no se reemplaza sola; al apartarla se crea otra y la anterior se conserva', async () => {
    const payload = await encrypt('uno');
    setKeyProtectorForTests({ ...plain, unprotect: async () => Buffer.alloc(3) });
    await expect(encrypt('dos')).rejects.toMatchObject({ code: 'CREDENTIALS_UNREADABLE' });

    setKeyProtectorForTests(plain);
    expect(await decrypt(payload)).toBe('uno');
    await setAsideKey();
    expect(await decrypt(await encrypt('tres'))).toBe('tres');
    await expect(decrypt(payload)).rejects.toMatchObject({ code: 'CREDENTIALS_UNREADABLE' });
    expect((await readdir(dataDir())).filter((name) => name.startsWith('credentials.key.unreadable-'))).toHaveLength(1);
  });

  it('si otra sesión apartó la clave y creó otra, se usa la nueva', async () => {
    await encrypt('uno');
    vi.resetModules();
    const other = await import('../src/lib/crypto.js');
    other.setKeyProtectorForTests(plain);
    await other.setAsideKey();
    const fromOther = await other.encrypt('dos');

    expect(await decrypt(fromOther)).toBe('dos');
    expect(await other.decrypt(await encrypt('tres'))).toBe('tres');
  });

  it('la clave se abre una sola vez mientras el archivo no cambie', async () => {
    const payload = await encrypt('uno');
    const unprotect = vi.fn(plain.unprotect);
    setKeyProtectorForTests({ ...plain, unprotect });
    await Promise.all([decrypt(payload), decrypt(payload), encrypt('dos')]);
    await decrypt(payload);
    expect(unprotect).toHaveBeenCalledTimes(1);
  });

  it('funciona con la carpeta de datos detrás de un enlace', async () => {
    const real = mkdtempSync(join(tmpdir(), 'datos-reales-'));
    const link = `${real}-enlace`;
    symlinkSync(real, link, 'junction');
    vi.stubEnv('GTM_AGENT_DATA_DIR', join(link, 'nueva'));
    try {
      expect(await decrypt(await encrypt('uno'))).toBe('uno');
      expect((await readdir(join(real, 'nueva'))).sort()).toEqual(expect.arrayContaining(['credentials.key']));
    } finally {
      vi.unstubAllEnvs();
      unlinkSync(link);
      rmSync(real, { recursive: true });
    }
  });

  it('apartar una clave que no existe no falla', async () => {
    await expect(setAsideKey()).resolves.toBeUndefined();
  });
});
