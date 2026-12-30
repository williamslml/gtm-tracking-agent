/** lib/dpapi.ts con el Windows real de este equipo, y sin él. La clave es inventada. */
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { decrypt, encrypt, setKeyProtectorForTests } from '../src/lib/crypto.js';
import { windowsProtector } from '../src/lib/dpapi.js';

const realPlatform = process.platform;
const pretend = (platform: string) => Object.defineProperty(process, 'platform', { value: platform });

afterEach(() => {
  pretend(realPlatform);
  vi.unstubAllEnvs();
});

describe.runIf(realPlatform === 'win32')('DPAPI real', () => {
  it('protege y abre la clave, y nada queda en claro', async () => {
    const key = randomBytes(32);
    const payload = await windowsProtector.protect(key);
    expect(payload.includes(key)).toBe(false);
    expect((await windowsProtector.unprotect(payload)).equals(key)).toBe(true);

    payload[payload.length - 1]! ^= 1;
    await expect(windowsProtector.unprotect(payload)).rejects.toMatchObject({ code: 'CREDENTIALS_UNREADABLE' });
  }, 120_000);

  it('cifra y descifra con la clave del equipo, también al volver a abrir', async () => {
    setKeyProtectorForTests(null);
    const payload = await encrypt('acceso inventado');
    setKeyProtectorForTests(null);
    expect(await decrypt(payload)).toBe('acceso inventado');
  }, 120_000);

  it('si PowerShell no arranca, el acceso guardado no se da por perdido', async () => {
    const empty = mkdtempSync(join(tmpdir(), 'sin-windows-'));
    vi.stubEnv('SystemRoot', empty);
    try {
      await expect(windowsProtector.unprotect(Buffer.from('x'))).rejects.toMatchObject({
        code: 'CONFIG_ERROR',
        retryable: true,
      });
    } finally {
      rmSync(empty, { recursive: true });
    }
  });
});

it('fuera de Windows no guarda nada y dice por qué', async () => {
  setKeyProtectorForTests(null);
  pretend('linux');
  await expect(encrypt('acceso inventado')).rejects.toMatchObject({
    code: 'CONFIG_ERROR',
    message: expect.stringMatching(/solo se conecta a Google desde Windows/),
  });
});
