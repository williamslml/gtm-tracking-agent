/* eslint-disable @typescript-eslint/no-explicit-any */
// Corre el SDK real (JS plano) y lee globals del navegador sin tipos propios.
/** Datos: qué se lee, cómo se limpia y qué nunca sale en claro. */
import { type Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeBrowser, defaultLauncher } from '../src/browser/sessions.js';
import { openSite, type SiteOptions } from './helpers/sdk-site.js';

const param = (key: string, source: string, rest: object = {}) => ({ key, source, ...rest });

describe('SDK - datos', () => {
  let browser: Browser;
  beforeAll(async () => {
    browser = await defaultLauncher();
  }, 120_000);
  afterAll(async () => {
    if (browser) await closeBrowser(browser);
  }, 120_000);

  const open = (options: Partial<SiteOptions>) =>
    openSite(browser, { pages: { '*': '<button id="go">Ir</button>' }, ...options });

  it('un dato que no se encuentra en un formulario, una página o un mensaje sale vacío, nunca el cuerpo entero', async () => {
    const site = await open({
      api: { '/api/alta': { body: '<html>clave=secreta-9</html>' } },
      events: [
        {
          id: 'alta',
          name: 'alta',
          eventType: 'custom',
          trigger: 'http-request',
          xhrConfig: { endpoint: '/api/alta', captureResponse: true },
          parameters: [
            param('plan', 'httpRequestPayload', { value: 'plan' }),
            param('falta', 'httpRequestPayload', { value: 'otro' }),
            param('respuesta', 'httpResponseData', { value: 'total' }),
          ],
        },
        {
          id: 'json',
          name: 'json',
          eventType: 'custom',
          trigger: 'http-request',
          xhrConfig: { endpoint: '/api/json' },
          parameters: [param('plan', 'httpRequestPayload', { value: 'datos.plan' })],
        },
        {
          id: 'mensaje',
          name: 'mensaje',
          eventType: 'custom',
          trigger: 'postmessage',
          parameters: [param('monto', 'postMessageData', { value: 'monto' })],
        },
      ],
    });
    await site.page.evaluate(async () => {
      await fetch('/api/alta', { method: 'POST', body: 'plan=Pro+Anual&clave=secreta-9' });
      await fetch('/api/json', { method: 'POST', body: '{"datos":{"plan":"basico"},"clave":"secreta-9"}' });
      window.postMessage('texto con secreta-9', '*');
    });
    const events = await site.events();
    expect(events.map(({ name, plan }) => [name, plan])).toEqual([
      ['alta', 'pro anual'],
      ['json', 'basico'],
      ['mensaje', undefined],
    ]);
    expect(JSON.stringify(events)).not.toContain('secreta');
    await site.close();
  });
});
