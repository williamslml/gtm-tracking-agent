/** Comprobación del tag del SDK antes de habilitarla para una versión. */
import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/stape/gateway.js', async () => (await import('./helpers/fake-gtm.js')).gatewayMock());
vi.mock('../src/browser/sdk-check.js', () => ({ checkSdkInBrowser: vi.fn() }));

import { checkSdkInBrowser } from '../src/browser/sdk-check.js';
import { withBrowserLock } from '../src/browser/browser-lock.js';
import { pendingBrowsers } from '../src/browser/sessions.js';
import { testedFingerprint } from '../src/catalog/config-fingerprint.js';
import { setSdkReleaseForTests, sdkUrl } from '../src/config/sdk-release.js';
import { buildTrackingSdkTagHtml } from '../src/gtm/tracking-sdk-install.js';
import { withPropertyLock } from '../src/lib/process-lock.js';
import { checkTrackingSdk } from '../src/qa/sdk-check.js';
import { propertyState } from '../src/store/state.js';
import { fakeGtm, registerTestProperty, type FakeContainer } from './helpers/fake-gtm.js';

const content = 'window.tracker={}';
const release = {
  repository: 'prueba/sdk',
  commit: 'a'.repeat(40),
  version: '9.9.9',
  file: 'tracking-sdk.min.js',
  integrity: `sha384-${createHash('sha384').update(content).digest('base64')}`,
};
const browserCheck = vi.mocked(checkSdkInBrowser);
const passed = {
  passed: true,
  problem: null,
  loadedVersion: '9.9.9',
  detail: 'SDK 9.9.9 cargado una sola vez y con integridad.',
};

let container: FakeContainer;

function addSdkTag(url = sdkUrl()!, extra: object = {}): string {
  return container.addTag({
    name: '[Agent] SDK de Tracking',
    type: 'html',
    parameter: [
      { type: 'template', key: 'html', value: buildTrackingSdkTagHtml({ url, integrity: release.integrity }) },
    ],
    firingTriggerId: ['1'],
    ...extra,
  }).tagId!;
}

beforeEach(async () => {
  vi.clearAllMocks();
  fakeGtm.reset();
  setSdkReleaseForTests(release);
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(content))
  );
  browserCheck.mockResolvedValue(passed);
  container = await registerTestProperty('sitio');
});

afterEach(() => {
  setSdkReleaseForTests(null);
  vi.unstubAllGlobals();
});

describe('comprobar el SDK de un workspace', () => {
  it('lo prueba con el entorno de QA y guarda el resultado con la huella del tag', async () => {
    const tagId = addSdkTag();
    expect(await checkTrackingSdk('sitio', { workspaceId: container.workspace().workspaceId })).toEqual(passed);
    expect(browserCheck.mock.calls[0]![0]).toEqual({
      baseUrl: 'https://sitio.test',
      expected: { url: sdkUrl(), integrity: release.integrity, version: '9.9.9' },
      environment: { environmentId: '2', authorizationCode: 'codigo-de-prueba', containerPublicId: container.publicId },
    });
    expect(container.versions).toHaveLength(1);
    expect(container.liveVersionId).toBeNull();
    expect(propertyState('sitio').sdkCheck).toMatchObject({
      passed: true,
      sdkVersion: '9.9.9',
      tagFingerprint: testedFingerprint(container.versions[0]!, tagId),
      detail: passed.detail,
    });
  });

  it('un fallo también se guarda: reemplaza una comprobación anterior que pasó', async () => {
    addSdkTag();
    await checkTrackingSdk('sitio', { workspaceId: container.workspace().workspaceId });
    browserCheck.mockResolvedValue({
      passed: false,
      problem: 'csp',
      loadedVersion: null,
      detail: 'La CSP bloquea jsDelivr.',
    });
    await checkTrackingSdk('sitio', { workspaceId: container.workspace().workspaceId });
    expect(propertyState('sitio').sdkCheck).toMatchObject({ passed: false, detail: 'La CSP bloquea jsDelivr.' });
  });

  it.each([
    ['falta', () => undefined],
    ['está en pausa', () => addSdkTag(undefined, { paused: true })],
    ['carga desde otro origen', () => addSdkTag('https://sdk.ejemplo.com/tracking-sdk.js')],
    [
      'es de otra versión',
      () =>
        addSdkTag(
          'https://cdn.jsdelivr.net/gh/prueba/sdk@aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/sdk/releases/1.0.0/tracking-sdk.min.js'
        ),
    ],
    ['está repetido', () => (addSdkTag(), addSdkTag(undefined, { name: 'Copia del SDK' }))],
  ])('no abre el navegador ni guarda nada si el tag %s', async (_name, prepare) => {
    prepare();
    await expect(checkTrackingSdk('sitio', { workspaceId: container.workspace().workspaceId })).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
    });
    expect(browserCheck).not.toHaveBeenCalled();
    expect(propertyState('sitio').sdkCheck).toBeNull();
  });

  it('si se crea otra versión durante la prueba no guarda el resultado', async () => {
    addSdkTag();
    browserCheck.mockImplementation(async () => {
      container.publishWorkspace();
      return passed;
    });
    await expect(checkTrackingSdk('sitio', { workspaceId: container.workspace().workspaceId })).rejects.toMatchObject({
      code: 'GTM_CONFLICT',
    });
    expect(propertyState('sitio').sdkCheck).toBeNull();
  });

  it('espera su turno si otra operación usa la propiedad', async () => {
    addSdkTag();
    let release!: () => void;
    const other = withPropertyLock('sitio', () => new Promise<void>((resolve) => (release = resolve)));
    const check = checkTrackingSdk('sitio', { workspaceId: container.workspace().workspaceId });
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(container.versions).toEqual([]);
    release();
    await other;
    expect(await check).toEqual(passed);
  });
});

describe('comprobar lo publicado', () => {
  it('solo mira el sitio: no crea versiones, no usa entorno y no cambia lo guardado', async () => {
    expect(await checkTrackingSdk('sitio', 'published')).toEqual(passed);
    expect(browserCheck.mock.calls[0]![0].environment).toBeUndefined();
    expect(fakeGtm.calls).toEqual([]);
    expect(propertyState('sitio').sdkCheck).toBeNull();
  });
});

describe('progreso y cancelación', () => {
  const target = () => ({ workspaceId: container.workspace().workspaceId });

  it('informa cada paso', async () => {
    addSdkTag();
    const progress = vi.fn();
    await checkTrackingSdk('sitio', target(), { progress });
    expect(progress.mock.calls).toEqual([
      [0, 2, 'Creando la versión de prueba'],
      [1, 2, 'Comprobando el SDK en el sitio'],
    ]);
  });

  it.each([
    ['devuelve un resultado', async () => ({ ...passed, passed: false })],
    [
      'falla porque se cerró',
      async () => {
        throw new Error('Target closed');
      },
    ],
  ])(
    'cancelada a mitad de la prueba cierra el navegador y no guarda nada, aunque el navegador %s',
    async (_name, finish) => {
      addSdkTag();
      const controller = new AbortController();
      const close = vi.fn(async () => undefined);
      browserCheck.mockImplementation(async () => {
        pendingBrowsers.set({ close, contexts: () => [] } as never, Date.now());
        controller.abort(new Error('cancelado'));
        return finish();
      });
      await expect(checkTrackingSdk('sitio', target(), { signal: controller.signal })).rejects.toThrow('cancelado');
      expect(close).toHaveBeenCalledTimes(1);
      expect(propertyState('sitio').sdkCheck).toBeNull();
    }
  );

  it('cancelada mientras espera el navegador no cierra el de otro trabajo', async () => {
    let release!: () => void;
    const close = vi.fn(async () => undefined);
    const other = withBrowserLock('qa', () => new Promise<void>((resolve) => (release = resolve)));
    pendingBrowsers.set({ close, contexts: () => [] } as never, Date.now());
    const controller = new AbortController();
    const check = checkTrackingSdk('sitio', 'published', { signal: controller.signal });
    // Se cancela con el trabajo ya en la cola del navegador, no antes de llegar a ella.
    await vi.waitFor(() => expect(fetch).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 100));
    controller.abort(new Error('cancelado'));
    release();
    await other;
    await expect(check).rejects.toThrow('cancelado');
    expect(close).not.toHaveBeenCalled();
    expect(browserCheck).not.toHaveBeenCalled();
    pendingBrowsers.clear();
  });
});

describe('antes de empezar', () => {
  it('sin paquete publicado se detiene sin tocar GTM', async () => {
    setSdkReleaseForTests({ ...release, commit: null });
    await expect(checkTrackingSdk('sitio', { workspaceId: '1' })).rejects.toMatchObject({ code: 'CONFIG_ERROR' });
    expect(fakeGtm.calls).toEqual([]);
    expect(browserCheck).not.toHaveBeenCalled();
  });

  it('sin dirección del sitio pide agregarla', async () => {
    await registerTestProperty('sin-sitio', { baseUrl: '' });
    await expect(checkTrackingSdk('sin-sitio', 'published')).rejects.toThrow(/dirección del sitio/);
  });
});
