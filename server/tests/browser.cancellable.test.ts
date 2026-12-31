/** Cancelar un trabajo de navegador: nada se abre ni se repite después, y no queda nada abierto. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { withCancellableBrowser } from '../src/browser/cancellable.js';
import { performInteraction } from '../src/browser/qa-interactions.js';
import { closeAllQaSessions, openBrowser, pendingBrowsers, sessions } from '../src/browser/sessions.js';

const fakeBrowser = () => ({ contexts: () => [], close: vi.fn(async () => undefined) });

beforeEach(() => vi.stubEnv('QA_TARGET_TIMEOUT_MS', '10'));
afterEach(async () => {
  vi.unstubAllEnvs();
  await closeAllQaSessions();
});

it('no abre otro navegador después de cancelar', async () => {
  const controller = new AbortController();
  const launch = vi.fn(async () => fakeBrowser() as never);
  const run = withCancellableBrowser('qa', controller.signal, async () => {
    await openBrowser(launch);
    controller.abort(new Error('cancelado'));
    await openBrowser(launch);
  });
  await expect(run).rejects.toThrow('cancelado');
  expect(launch).toHaveBeenCalledTimes(1);
});

it('cierra el navegador que se estaba abriendo al cancelar', async () => {
  const controller = new AbortController();
  const browser = fakeBrowser();
  const used = vi.fn();
  const run = withCancellableBrowser('qa', controller.signal, async () => {
    await openBrowser(async () => {
      controller.abort(new Error('cancelado'));
      return browser as never;
    });
    used();
  });
  await expect(run).rejects.toThrow('cancelado');
  expect(browser.close).toHaveBeenCalled();
  expect(used).not.toHaveBeenCalled();
  expect(pendingBrowsers.size).toBe(0);
});

it('cierra lo que el trabajo alcanzó a registrar mientras se cancelaba', async () => {
  const controller = new AbortController();
  const browser = fakeBrowser();
  const run = withCancellableBrowser('qa', controller.signal, async () => {
    controller.abort(new Error('cancelado'));
    sessions.set('tarde', { browser, context: {}, page: {}, networkCalls: [], lastUsedAt: Date.now() } as never);
  });
  await expect(run).rejects.toThrow('cancelado');
  expect(browser.close).toHaveBeenCalled();
  expect(sessions.size).toBe(0);
});

it('no hace la siguiente acción en la página después de cancelar', async () => {
  const controller = new AbortController();
  const click = vi.fn(async () => controller.abort(new Error('cancelado')));
  const step = () => performInteraction({ click } as never, { type: 'click', selector: '#comprar' });
  await expect(
    withCancellableBrowser('qa', controller.signal, async () => {
      await step();
      await step();
    })
  ).rejects.toThrow('cancelado');
  expect(click).toHaveBeenCalledTimes(1);
});

it('sin cancelar, un trabajo no afecta al siguiente', async () => {
  const old = new AbortController();
  await withCancellableBrowser('qa', old.signal, async () => undefined);
  old.abort();
  await expect(
    withCancellableBrowser('qa', undefined, () => openBrowser(async () => fakeBrowser() as never))
  ).resolves.toBeDefined();
});
