/**
 * Captura de la red de una página de QA. Todos los modos de prueba usan esta
 * misma captura, para que ninguno se quede sin el cuerpo de los envíos.
 */
import type { BrowserContext, Page } from 'playwright';
import { childLogger } from '../lib/logger.js';
import type { NetworkCall } from './types.js';

const log = childLogger('browser.network');

interface CdpSession {
  send: (method: string, params?: Record<string, unknown>) => Promise<unknown>;
  on: (
    event: string,
    cb: (payload: {
      requestId?: string;
      request?: { url?: string; method?: string; postData?: string; hasPostData?: boolean };
    }) => void
  ) => void;
}

/**
 * Llena `networkCalls` con lo que envía la página. Devuelve una función que
 * espera los cuerpos que todavía se están pidiendo: hay que llamarla antes de
 * analizar la red.
 */
export async function captureNetwork(
  context: BrowserContext,
  page: Page,
  networkCalls: NetworkCall[],
  sessionId: string
): Promise<() => Promise<void>> {
  const pendingBodies: Array<Promise<unknown>> = [];

  // Playwright **no** emite `page.on('request')` para beacons: sin CDP el QA no
  // veía el hit del tag de GA4. Con un contexto falso (tests) no existe
  // `newCDPSession` y se sigue con el listener de la página.
  try {
    const cdp = await (context as unknown as { newCDPSession?: (page: Page) => Promise<CdpSession> }).newCDPSession?.(page);
    if (cdp) {
      await cdp.send('Network.enable');
      cdp.on('Network.requestWillBeSent', (event) => {
        const url = event.request?.url;
        if (!url) return;
        const requestId = event.requestId;
        const method = event.request?.method ?? 'GET';
        // Si el listener de la página ya registró esta URL (mismo request, sin
        // cuerpo), se le completa el cuerpo en vez de duplicarlo: el nombre del
        // evento de GA4 viaja en el POST.
        const existing = networkCalls.find((call) => call.url === url && Date.now() - call.timestamp < 50);
        const call: NetworkCall = existing ?? { url, method, timestamp: Date.now(), body: undefined };
        if (!existing) networkCalls.push(call);
        if (event.request?.postData) call.body = event.request.postData;
        // Las etiquetas de plataforma usan `sendBeacon` y ahí `postData` suele
        // venir vacío, así que se pide aparte para todo POST sin cuerpo.
        if (!call.body && requestId && (event.request?.hasPostData || method === 'POST')) {
          pendingBodies.push(
            cdp
              .send('Network.getRequestPostData', { requestId })
              .then((data) => {
                const postData = (data as { postData?: string } | undefined)?.postData;
                if (postData) call.body = postData;
              })
              .catch(() => {})
          );
        }
      });
    }
  } catch (error) {
    log.warn({ err: error, sessionId }, 'no se pudo capturar la red por CDP; se usa el listener de la página');
  }

  page.on('request', (request) => {
    networkCalls.push({ url: request.url(), method: request.method(), timestamp: Date.now() });
  });

  return async () => {
    await Promise.allSettled(pendingBodies);
  };
}
