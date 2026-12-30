/**
 * Validación por red de tags base y de eventos medidos por sus hits (modo smoke del QA).
 */
import type { Page } from 'playwright';
import type { Interaction, NetworkCall, QaSuiteItem } from './types.js';
import { countHits, waitForNetworkMatch } from './qa-checks.js';
import { runInteractionsWithSdkReady } from './qa-interactions.js';

/**
 * Una base (Google Tag de GA4, Ads o Floodlight, píxel de Meta o TikTok, UET, Clarity) no emite ningún
 * evento al dataLayer, así que se valida que la página envíe a la plataforma: corre las interacciones, da la gracia de tracking y espera el
 * request de la plataforma. Devuelve la evidencia (fragmentos vistos y conteo de
 * hits) o lanza si no llegó o si el conteo no es el esperado.
 */
export async function runNetworkSmoke(
  page: Page,
  item: QaSuiteItem,
  networkCalls: NetworkCall[],
  defaultTimeoutMs: number,
  beforeInteraction?: (interaction: Interaction, index: number) => Promise<void>
): Promise<{ matchedNetworkFragments: string[]; hitCount: number }> {
  // Un tag de EVENTO validado por red necesita que las interacciones corran ANTES de esperar el request, y
  // que el motor del SDK ya tenga el listener: si no, el clic se pierde y parece que el tag no disparó.
  // Con `eventConfig` se espera además el registro del evento.
  if (item.interactions.length > 0) {
    await runInteractionsWithSdkReady(page, item, item.interactions, defaultTimeoutMs, beforeInteraction);
  }

  // Margen para la capa de tracking: los tags de plataforma emiten su hit unos cientos de ms DESPUÉS del
  // evento, y algunos, como TikTok o LinkedIn, recién cuando el píxel termina de cargar. Sin esta espera
  // la verificación por plataforma vería "no hay hit" aunque el tag haya disparado.
  // `QA_TRACKING_GRACE_MS=0` la apaga.
  const trackingGraceMs = Number(process.env.QA_TRACKING_GRACE_MS ?? 1500);
  if (trackingGraceMs > 0) {
    await page.waitForTimeout(trackingGraceMs);
  }

  // Ventana propia (más larga que la de un elemento del DOM): el hit de un
  // tag de plataforma puede salir recién después de la navegación del
  // click y viajar agrupado con otros hits, así que con una espera corta
  // el item fallaría de forma intermitente.
  const networkTimeoutMs = Number(process.env.QA_NETWORK_MATCH_TIMEOUT_MS ?? 10000);
  const fragments = [...(item.networkMatch ?? []), ...(item.networkMatchAll ?? [])];
  await waitForNetworkMatch(networkCalls, item.networkMatch ?? [], networkTimeoutMs, item.networkMatchAll ?? []);
  // Evidencia: qué fragmentos se vieron y cuántos hits los cumplían (el
  // conteo detecta duplicados — un tag que dispara dos veces es un bug tan
  // real como uno que no dispara, y antes pasaba desapercibido).
  const verified = fragments.filter((fragment) => countHits(networkCalls, [fragment]) > 0);
  const hitCount = item.networkMatchAll?.length
    ? countHits(networkCalls, item.networkMatchAll)
    : countHits(networkCalls, fragments, 'some');
  if (item.expectHits !== undefined && hitCount !== item.expectHits) {
    throw new Error(
      `Se esperaban ${item.expectHits} envío(s) y salieron ${hitCount}: revisa si el tag dispara de más (duplicados) o de menos.`
    );
  }
  return { matchedNetworkFragments: verified, hitCount };
}
