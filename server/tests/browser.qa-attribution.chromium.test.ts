/** La QA solo aprueba lo que envió la configuración probada, con un navegador real. */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

const HOSTS = vi.hoisted(() => new Set(['public.test']));
vi.mock('../src/lib/ssrf-guard.js', async (importOriginal) => {
  const { guardWithLocalHosts } = await import('./helpers/browser.js');
  return guardWithLocalHosts(await importOriginal<typeof import('../src/lib/ssrf-guard.js')>(), HOSTS);
});
// Los tags del contenedor se escriben en la propia página: aquí no hay GTM del que pedir la vista previa.
vi.mock('../src/browser/route-interceptor.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/browser/route-interceptor.js')>()),
  installGtmPreview: vi.fn().mockResolvedValue({ missing: () => [], check: (result: unknown) => result }),
}));

import { bundledSdkSource } from '../src/browser/bundled-sdk.js';
import { resetSessionsForTests, runEventConfigPreview, runPairedQaSuite, runQaSuite } from '../src/browser/runner.js';
import type { QaSuiteItem } from '../src/browser/types.js';
import { localServer, REAL_BROWSER_TIMEOUT_MS, sharedBrowser, type LocalServer } from './helpers/browser.js';

vi.setConfig({ testTimeout: REAL_BROWSER_TIMEOUT_MS, hookTimeout: REAL_BROWSER_TIMEOUT_MS });
vi.stubEnv('QA_TARGET_TIMEOUT_MS', '2000');

const shared = sharedBrowser();
const sdk = bundledSdkSource().replaceAll('</script', '<\\/script');
/** Lo que el sitio ya tiene publicado, con otro id y el mismo nombre. */
const published = { id: 'pub_click', name: 'button_click', trigger: 'click', selector: '#btn' };
const tested = {
  id: 'evt_new',
  name: 'button_click',
  trigger: 'click',
  selector: '#btn',
  filters: { pageFilter: { enabled: true, mode: 'include', matchType: 'exact', paths: ['/'] } },
};

let scripts = '';
let site: LocalServer;

beforeAll(async () => {
  site = await localServer((_request, response) => {
    response
      .writeHead(200, { 'content-type': 'text/html' })
      .end(
        `<!doctype html><head><script>${sdk}</script>${scripts}</head><body><button id="btn">Comprar</button><a id="go" href="/gracias">Ir</a></body>`
      );
  });
});
afterEach(() => resetSessionsForTests());
afterAll(async () => {
  await shared.close();
  site.close();
});

const register = (...configs: unknown[]) =>
  `<script>${JSON.stringify(configs)}.forEach(function (c) { window.tracker.registerEvent(c); });</script>`;
const item = (eventConfig: Record<string, unknown> | undefined, extra: Partial<QaSuiteItem> = {}): QaSuiteItem => ({
  itemId: 'item-1',
  interactions: [{ type: 'click', selector: '#btn' }],
  expectedEvent: 'button_click',
  eventConfig,
  ...extra,
});
async function qa(page: string, qaItem: QaSuiteItem) {
  scripts = page;
  const [result] = await runQaSuite(
    { baseUrl: `http://public.test:${site.port}/`, authorizationCode: 'a', environmentId: '1', items: [qaItem] },
    shared.launcher
  );
  return result!;
}

describe('runQaSuite atribuye el evento a la configuración probada', () => {
  it('no aprueba un tag que no dispara aunque otro evento envíe el mismo nombre', async () => {
    const broken = { ...tested, selector: '#no-existe' };
    const result = await qa(register(published, broken), item(broken));

    expect(result.passed).toBe(false);
    expect(result.error).toContain('no lo envió la configuración probada');
  });

  it('no aprueba un tag que no llegó a registrarse', async () => {
    const result = await qa(`${register(published)}<script>window.tracker._events.evt_new = 1;</script>`, item(tested));

    expect(result.passed).toBe(false);
    expect(result.error).toContain('no lo envió la configuración probada');
  });

  it('aprueba el que sí dispara, aunque el sitio envíe también el mismo nombre', async () => {
    expect(await qa(register(published, tested), item(tested))).toMatchObject({ passed: true });
  });

  it('aprueba el que envía más tarde que el sitio', async () => {
    const slow = { ...tested, delayMs: 700 };
    expect(await qa(register(published, slow), item(slow))).toMatchObject({ passed: true });
  });

  it('aprueba el que envió antes de cambiar de página', async () => {
    const link = { ...tested, selector: '#go' };
    expect(await qa(register(link), item(link, { interactions: [{ type: 'click', selector: '#go' }] }))).toMatchObject({
      passed: true,
    });
  });

  it('no puede atribuir si otro tag usa el mismo id, y lo dice', async () => {
    const result = await qa(
      register({ ...tested, selector: '#no-existe' }, { ...published, id: 'evt_new' }),
      item({ ...tested, selector: '#no-existe' })
    );

    expect(result.passed).toBe(false);
    expect(result.error).toContain('No se puede confirmar quién envió el evento');
    expect(result.error).toContain('evt_new');
  });

  it('no aprueba en silencio con un SDK sin registro de decisiones', async () => {
    const result = await qa(`<script>window.tracker.getTrace = undefined;</script>${register(tested)}`, item(tested));

    expect(result.passed).toBe(false);
    expect(result.error).toContain('No se puede confirmar quién envió el evento');
  });

  it('un evento del código del sitio, sin SDK ni eventConfig, se sigue probando', async () => {
    const own =
      "<script>window.addEventListener('click', function () { window.dataLayer.push({ event: 'login_ok' }); });</script>";
    expect(await qa(own, item(undefined, { expectedEvent: 'login_ok', taggingStyle: 'native' }))).toMatchObject({
      passed: true,
    });
  });
});

describe('runPairedQaSuite', () => {
  const pair = async (emitter: Record<string, unknown>) => {
    scripts = register(published, emitter);
    return runPairedQaSuite(
      {
        baseUrl: `http://public.test:${site.port}/`,
        containerConfigs: {},
        emitter: item(emitter),
        receiver: item(emitter, { itemId: 'item-2', interactions: [] }),
      },
      shared.launcher
    );
  };

  it('no aprueba ningún lado si el emisor no es quien envía', async () => {
    const [emitter, receiver] = await pair({ ...tested, selector: '#no-existe' });
    expect(emitter.passed).toBe(false);
    expect(emitter.error).toContain('no lo envió la configuración probada');
    expect(receiver.passed).toBe(false);
  });

  it('aprueba los dos lados si envía el emisor', async () => {
    const [emitter, receiver] = await pair(tested);
    expect([emitter.passed, receiver.passed]).toEqual([true, true]);
  });
});

describe('un evento con varios disparadores (multiTriggerMode)', () => {
  const multi = {
    id: 'evt_multi',
    name: 'button_click',
    multiTriggerMode: 'or',
    triggers: [{ id: 't1', trigger: 'click', selector: '#btn' }],
  };

  it('se puede probar antes de crearlo', async () => {
    scripts = '';
    const result = await runEventConfigPreview(
      {
        baseUrl: `http://public.test:${site.port}/`,
        eventConfig: multi,
        interactions: [{ type: 'click', selector: '#btn' }],
        expectedEvent: 'button_click',
      },
      shared.launcher
    );
    expect(result).toMatchObject({ passed: true });
  });

  it('pasa la QA cuando dispara', async () => {
    expect(await qa(register(multi), item(multi))).toMatchObject({ passed: true });
  });
});
