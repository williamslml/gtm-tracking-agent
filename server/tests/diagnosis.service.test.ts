/** Diagnóstico: cada problema dice qué hacer y ninguno impide ver los demás. */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, expect, it, vi } from 'vitest';

vi.mock('../src/browser/sessions.js', async (original) => ({
  ...(await original<object>()),
  defaultLauncher: vi.fn(),
}));

import { defaultLauncher } from '../src/browser/sessions.js';
import { diagnose } from '../src/diagnosis/service.js';
import { AppError } from '../src/lib/errors.js';
import { dataPath } from '../src/lib/data-dir.js';
import { notesRoot } from '../src/store/notes.js';
import { connections } from '../src/stape/connection.js';

const launch = vi.mocked(defaultLauncher);
const byName = async () => Object.fromEntries((await diagnose()).checks.map((item) => [item.name, item]));

beforeEach(() => {
  launch
    .mockReset()
    .mockResolvedValue({ version: () => '1.2', contexts: () => [], close: async () => undefined } as never);
});

it('un equipo listo y sin conectar dice qué falta', async () => {
  const checks = await byName();
  expect(checks.Navegador).toMatchObject({ ok: true, detail: 'Disponible (1.2)' });
  expect(checks['Carpeta de datos']!.ok).toBe(true);
  for (const name of ['Tag Manager', 'Analytics'])
    expect(checks[name]).toMatchObject({ ok: false, detail: expect.stringContaining('gtm_connect') });
  expect((await diagnose()).ok).toBe(false);
});

it('un Node que el servidor no admite sale como problema, con la misma versión mínima que al arrancar', async () => {
  const versions = process.versions;
  Object.defineProperty(process, 'versions', { value: { ...versions, node: '22.0.0' }, configurable: true });
  try {
    expect((await byName()).Node).toMatchObject({ ok: false, detail: expect.stringContaining('Node 22.1') });
  } finally {
    Object.defineProperty(process, 'versions', { value: versions, configurable: true });
  }
});

it('no espera a un navegador que tarda en cerrarse', async () => {
  launch.mockResolvedValue({ version: () => '1.2', contexts: () => [], close: () => new Promise(() => {}) } as never);
  expect((await byName()).Navegador!.ok).toBe(true);
}, 10_000);

it('un punto que falla no oculta los demás ni muestra detalles internos', async () => {
  launch.mockRejectedValue(new AppError('CONFIG_ERROR', 'No se encontró Microsoft Edge ni Google Chrome.'));
  vi.spyOn(connections, 'status').mockRejectedValue(new Error('token=secreto'));
  const checks = await byName();
  expect(checks.Navegador).toMatchObject({ ok: false, detail: expect.stringContaining('Edge') });
  expect(checks['Tag Manager']).toMatchObject({ ok: false, detail: 'No se pudo comprobar.' });
  expect(checks.Node!.ok).toBe(true);
  vi.restoreAllMocks();
});

it('una carpeta de datos que no sirve dice la causa y la salida', async () => {
  const file = dataPath('ocupado');
  mkdirSync(dataPath(), { recursive: true });
  writeFileSync(file, '');
  vi.stubEnv('GTM_AGENT_DATA_DIR', file);
  try {
    const { ok, detail } = (await byName())['Carpeta de datos']!;
    expect(ok).toBe(false);
    expect(detail).toContain(file);
    expect(detail).toMatch(/hay un archivo con ese nombre.*reinicia Claude Code/);
  } finally {
    vi.unstubAllEnvs();
  }
});

it('avisa las carpetas que no se leen como clientes', async () => {
  expect((await byName())['Carpetas de clientes']!.ok).toBe(true);
  mkdirSync(join(notesRoot(), 'x'.repeat(90)), { recursive: true });
  expect((await byName())['Carpetas de clientes']).toMatchObject({
    ok: false,
    detail: expect.stringContaining('x'.repeat(90)),
  });
});
