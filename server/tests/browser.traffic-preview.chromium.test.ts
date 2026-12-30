/** La prueba previa de un evento no manda tráfico real a las plataformas y sigue lo que hace el sitio. */
import { describe, expect, it, vi } from 'vitest';

vi.mock('../src/lib/ssrf-guard.js', async (importOriginal) => {
  const { guardWithLocalHosts } = await import('./helpers/browser.js');
  const { TRAFFIC_HOSTS } = await import('./helpers/traffic-hosts.js');
  return guardWithLocalHosts(await importOriginal<typeof import('../src/lib/ssrf-guard.js')>(), TRAFFIC_HOSTS);
});

import { runEventConfigPreview } from '../src/browser/runner.js';
import {
  baseUrl,
  click,
  expectBrowsersClosed,
  expectNothingSent,
  launcher,
  siteWrites,
} from './helpers/traffic-site.js';

describe('ningún envío llega a las plataformas', () => {
  it('prueba previa de un evento, antes de crear nada en GTM', async () => {
    const eventConfig = {
      id: 'evt-1',
      name: 'Clic Demo',
      eventType: 'custom',
      trigger: 'click',
      selector: '#cta',
      parameters: [],
    };
    const result = await runEventConfigPreview(
      { baseUrl, eventConfig, interactions: click, expectedEvent: 'Clic Demo' },
      launcher
    );
    expect(result.error).toBeUndefined();
    expect(result.passed).toBe(true);
    await expectBrowsersClosed(result);
    await expectNothingSent();
    expect(siteWrites).toContain('POST /api/al-cargar');
  });

  it('prueba previa de un evento con pasos: el flujo completo, y su vencimiento adelantando el reloj', async () => {
    const flow = {
      id: 'flujo',
      name: 'Flujo Completo',
      eventType: 'custom',
      steps: [
        { trigger: 'click', selector: '#cta', remember: [{ as: 'ruta', source: 'pagePath' }] },
        { trigger: 'click', selector: '#cta' },
      ],
      parameters: [{ key: 'path', source: 'remembered', value: 'ruta' }],
    };
    const done = await runEventConfigPreview(
      {
        baseUrl,
        eventConfig: flow,
        interactions: [...click, { type: 'wait', ms: 1000 }, ...click],
        expectedEvent: 'Flujo Completo',
      },
      launcher
    );
    expect(done.error).toBeUndefined();
    expect(done.observedDataLayer).toContainEqual(
      expect.objectContaining({ event_name: 'flujo_completo', event_data: { path: new URL(baseUrl).pathname } })
    );

    const abandoned = {
      ...flow,
      id: 'abandono',
      steps: [flow.steps[0]!, { trigger: 'click', selector: '#nunca' }],
      within: 60000,
      otherwise: { name: 'Flujo Abandonado' },
    };
    const expired = await runEventConfigPreview(
      {
        baseUrl,
        eventConfig: abandoned,
        interactions: [...click, { type: 'advance', ms: 60001 }],
        expectedEvent: 'Flujo Abandonado',
      },
      launcher
    );
    expect(expired.error).toBeUndefined();
    expect(expired.observedDataLayer).toContainEqual(expect.objectContaining({ event_name: 'flujo_abandonado' }));

    // Sin adelantar el reloj no sale nada, y la prueba dice hasta dónde llegó el flujo.
    const waiting = await runEventConfigPreview(
      { baseUrl, eventConfig: abandoned, interactions: click, expectedEvent: 'Flujo Abandonado' },
      launcher
    );
    expect(waiting.passed).toBe(false);
    expect(waiting.sdkTrace).toContainEqual({ id: 'abandono', reason: 'step', detail: 0 });
    await expectBrowsersClosed(done, expired, waiting);
  });

  it('la prueba previa usa el SDK del plugin aunque el sitio ya cargue otra versión', async () => {
    const flow = {
      id: 'flujo',
      name: 'Con Pasos',
      eventType: 'custom',
      steps: [{ trigger: 'click', selector: 'a' }],
      parameters: [],
    };
    const result = await runEventConfigPreview(
      {
        baseUrl: new URL('/sdk-viejo', baseUrl).href,
        eventConfig: flow,
        interactions: [{ type: 'click', selector: 'a' }],
        expectedEvent: 'Con Pasos',
      },
      launcher
    );
    expect(result.error).toBeUndefined();
    expect(result.passed).toBe(true);
    await expectBrowsersClosed(result);
  });

  it.each([
    [
      'un enlace que cambia de página',
      '/multipagina',
      { trigger: 'click', selector: 'a' },
      [{ type: 'click' as const, selector: 'a' }],
    ],
    [
      'un formulario que cambia de página',
      '/multipagina',
      { trigger: 'form-submit', selector: 'form' },
      [{ type: 'click' as const, selector: 'button' }],
    ],
    [
      'una lista desplegable',
      '/multipagina',
      { trigger: 'change', selector: 'select' },
      [{ type: 'fill' as const, selector: 'select', value: 'Plan B' }],
    ],
    [
      'un campo de texto',
      '/multipagina',
      { trigger: 'change', selector: 'input' },
      [{ type: 'fill' as const, selector: 'input', value: 'hola' }],
    ],
    [
      'un sitio con política de contenido estricta',
      '/csp',
      { trigger: 'click', selector: 'a' },
      [{ type: 'click' as const, selector: 'a' }],
    ],
  ])('prueba previa en %s', async (_name, path, trigger, interactions) => {
    const eventConfig = {
      id: 'evt-1',
      name: 'accion',
      eventType: 'custom',
      parameters: [{ key: 'path', source: 'pagePath' }],
      ...trigger,
    };
    const result = await runEventConfigPreview(
      { baseUrl: new URL(path, baseUrl).href, eventConfig, interactions, expectedEvent: 'accion' },
      launcher
    );
    expect(result.error).toBeUndefined();
    expect(result.observedDataLayer).toContainEqual(
      expect.objectContaining({ event_name: 'accion', event_data: { path } })
    );
    await expectBrowsersClosed(result);
  });
});
