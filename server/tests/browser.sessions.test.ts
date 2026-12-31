/** Navegador instalado, cierre con límite de tiempo y limpieza de sesiones. */
import { chromium } from 'playwright';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  closeAllQaSessions,
  closeBrowser,
  defaultLauncher,
  MAX_IDLE_SESSIONS,
  pendingBrowsers,
  releaseSession,
  sessions,
} from '../src/browser/sessions.js';
import { withoutGuardFailures } from '../src/browser/live-traffic-guard.js';

const fakeBrowser = (close: () => Promise<void> = async () => undefined) => {
  const context = { close: vi.fn(async () => undefined) };
  return { context, close: vi.fn(close), contexts: () => [context] };
};

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  sessions.clear();
  pendingBrowsers.clear();
});

describe('defaultLauncher', () => {
  const missing = (channel: string) =>
    new Error(`browserType.launch: Chromium distribution '${channel}' is not found at C:\\x.exe`);

  it('usa Edge; si falta, Chrome; y no muestra la ventana', async () => {
    const browser = fakeBrowser();
    const launch = vi
      .spyOn(chromium, 'launch')
      .mockRejectedValueOnce(missing('msedge'))
      .mockResolvedValueOnce(browser as never);
    expect(await defaultLauncher()).toBe(browser);
    expect(launch.mock.calls.map(([options]) => [options!.channel, options!.headless])).toEqual([
      ['msedge', true],
      ['chrome', true],
    ]);
  });

  it('sin ninguno explica qué instalar', async () => {
    vi.spyOn(chromium, 'launch')
      .mockRejectedValueOnce(missing('msedge'))
      .mockRejectedValueOnce(missing('chrome'))
      .mockRejectedValueOnce(new Error("Executable doesn't exist at C:\\y.exe"));
    await expect(defaultLauncher()).rejects.toMatchObject({
      code: 'CONFIG_ERROR',
      message: expect.stringMatching(/Edge.*Chrome/),
    });
  });

  it('un fallo distinto no se oculta probando otro navegador', async () => {
    const launch = vi.spyOn(chromium, 'launch').mockRejectedValue(new Error('spawn EACCES'));
    await expect(defaultLauncher()).rejects.toThrow('EACCES');
    expect(launch).toHaveBeenCalledTimes(1);
  });
});

describe('closeBrowser', () => {
  it('cierra las páginas y no espera a un proceso que tarda en salir', async () => {
    vi.useFakeTimers();
    const browser = fakeBrowser(() => new Promise(() => undefined));
    const closing = closeBrowser(browser as never);
    await vi.advanceTimersByTimeAsync(2_000);
    await closing;
    expect(browser.context.close).toHaveBeenCalled();
    expect(browser.close).toHaveBeenCalled();
  });

  it('no falla si el navegador ya se había cerrado y no deja temporizadores', async () => {
    vi.useFakeTimers();
    await closeBrowser(fakeBrowser(() => Promise.reject(new Error('closed'))) as never);
    expect(vi.getTimerCount()).toBe(0);
  });
});

it('de las sesiones terminadas guarda solo las últimas, y nunca cierra una en uso', async () => {
  const add = (id: string, inUse: boolean, lastUsedAt: number) => {
    const close = vi.fn(async () => undefined);
    sessions.set(id, { browser: { close }, context: {}, page: {}, networkCalls: [], lastUsedAt, inUse } as never);
    return close;
  };
  const busy = add('en-uso', true, 0);
  const oldest = add('vieja', false, 1);
  for (let index = 0; index < MAX_IDLE_SESSIONS; index += 1) {
    add(`s${index}`, true, index + 2);
    releaseSession(`s${index}`);
  }
  await vi.waitFor(() => expect(oldest).toHaveBeenCalled());
  expect(sessions.has('vieja')).toBe(false);
  expect(sessions.size).toBe(MAX_IDLE_SESSIONS + 1);
  expect(busy).not.toHaveBeenCalled();
});

it('closeAllQaSessions cierra las sesiones y los navegadores que todavía se estaban abriendo', async () => {
  const [used, opening] = [fakeBrowser(), fakeBrowser()];
  sessions.set('a', { browser: used, lastUsedAt: 0 } as never);
  pendingBrowsers.set(opening as never, 0);
  await closeAllQaSessions();
  expect([used.close, opening.close].map((close) => close.mock.calls.length)).toEqual([1, 1]);
  expect([sessions.size, pendingBrowsers.size]).toEqual([0, 0]);
});

it('withoutGuardFailures quita solo los cortes de la guarda', () => {
  const real = 'GET https://sitio.test/app.js (net::ERR_CONNECTION_RESET)';
  expect(withoutGuardFailures(['POST https://x.test/g/collect (net::ERR_BLOCKED_BY_CLIENT)', real])).toEqual([real]);
  expect(withoutGuardFailures(undefined)).toBeUndefined();
});
