/* eslint-disable @typescript-eslint/no-explicit-any */
// Corre el SDK real (JS plano) y lee globals del navegador sin tipos propios.
/** Detección: qué activa un evento, cuántas veces y qué no toca del sitio. */
import { type Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeBrowser, defaultLauncher } from '../src/browser/sessions.js';
import { openSite, ORIGIN, type SiteOptions } from './helpers/sdk-site.js';

const param = (key: string, source: string, rest: object = {}) => ({ key, source, ...rest });

describe('SDK - detección', () => {
  let browser: Browser;
  beforeAll(async () => {
    browser = await defaultLauncher();
  }, 120_000);
  afterAll(async () => {
    if (browser) await closeBrowser(browser);
  }, 120_000);

  const open = (options: Partial<SiteOptions>) =>
    openSite(browser, { pages: { '*': '<button id="go">Ir</button>' }, ...options });

  it('vigilar el almacenamiento no le avisa al sitio de sus propias escrituras', async () => {
    const config = { storageType: 'localStorage', key: 'carro' };
    const site = await open({
      events: [
        { id: 'uno', name: 'uno', eventType: 'custom', trigger: 'storage-change', storageChangeConfig: config },
        {
          id: 'dos',
          name: 'dos',
          eventType: 'custom',
          multiTriggerMode: 'or',
          triggers: [{ id: 'a', trigger: 'storage-change', storageChangeConfig: config }],
        },
      ],
    });
    const heard = await site.page.evaluate(() => {
      let count = 0;
      window.addEventListener('storage', () => {
        count++;
        localStorage.setItem('eco', String(count));
      });
      localStorage.setItem('carro', '1');
      localStorage.setItem('otra', '1');
      return count;
    });
    expect(heard).toBe(0);
    expect((await site.names()).sort()).toEqual(['dos', 'uno']);

    // Lo que cambia otra pestaña se sigue contando. Dos eventos iguales en menos de dos segundos cuentan como uno.
    await site.page.waitForTimeout(2100);
    const other = await site.context.newPage();
    await other.route('**/*', (route) => route.fulfill({ contentType: 'text/html', body: '' }));
    await other.goto(ORIGIN);
    await other.evaluate(() => localStorage.setItem('carro', '2'));
    await expect.poll(() => site.names(0)).toHaveLength(3);
    await site.close();
  });

  it('storage-change ve el cambio de una cookie, también después de un signo igual, y solo en su clave', async () => {
    const site = await open({
      before: () => (document.cookie = 'token=a=1'),
      events: [
        {
          id: 'c',
          name: 'cambio',
          eventType: 'custom',
          trigger: 'storage-change',
          storageChangeConfig: { storageType: 'cookie', key: 'token' },
          parameters: [param('valor', 'cookie', { value: 'token' })],
        },
      ],
    });
    await site.page.evaluate(() => (document.cookie = 'otra=1'));
    expect(await site.names(1200)).toEqual([]);
    await site.page.evaluate(() => (document.cookie = 'token=a=2'));
    await expect.poll(() => site.events(0)).toEqual([{ name: 'cambio', valor: 'a=2' }]);
    await site.close();
  });
});
