/**
 * Validación por red de tags base y de eventos medidos por sus hits (modo smoke del QA).
 */
import type { Page } from 'playwright';
import type { Interaction, NetworkCall, QaSuiteItem } from './types.js';
import { waitForNetworkMatch } from './qa-checks.js';
import { runInteractionsWithSdkReady } from './qa-interactions.js';

/**
 * Modo smoke para **tags base**: una base (Google Tag de GA4, Ads o Floodlight, píxel de Meta o TikTok,
 * UET, Clarity) no emite ningún evento al dataLayer, así que se valida que la página envíe un request al
 * dominio de la plataforma. Los requests ya se capturan en `networkCalls`.
 */
/**
 * Segmentos "hit" de una request: la URL y cada línea del cuerpo (GA4 agrupa
 * varios hits en un POST separados por `\r\n`). Así el conteo es por hit y no
 * por request — si dos hits van en el mismo POST, son dos hits.
 */
function hitSegments(call: NetworkCall): string[] {
  const body = call.body ?? '';
  return [call.url, ...body.split(/\r\n|\n/).filter((line) => line.trim().length > 0)];
}

/** ¿Algún hit de la sesión contiene el fragmento (URL o cuerpo, tolerando codificación)? */
function networkCallMatches(networkCalls: NetworkCall[], fragment: string): boolean {
  return networkCalls.some((call) =>
    hitSegments(call).some((segment) => {
      if (segment.includes(fragment)) return true;
      try {
        return decodeURIComponent(segment.replace(/\+/g, '%20')).includes(fragment);
      } catch {
        return false;
      }
    })
  );
}

/** Cuántos hits cumplen TODOS los fragmentos (conteo para detectar duplicados). */
function countHitsWithAllFragments(networkCalls: NetworkCall[], fragments: string[]): number {
  if (fragments.length === 0) return 0;
  let count = 0;
  for (const call of networkCalls) {
    for (const segment of hitSegments(call)) {
      if (fragments.every((fragment) => segment.includes(fragment))) count++;
    }
  }
  return count;
}

/** Cuántos hits cumplen ALGUNO de los fragmentos (conteo para detectar duplicados). */
function countHitsWithAnyFragment(networkCalls: NetworkCall[], fragments: string[]): number {
  if (fragments.length === 0) return 0;
  let count = 0;
  for (const call of networkCalls) {
    for (const segment of hitSegments(call)) {
      if (fragments.some((fragment) => segment.includes(fragment))) count++;
    }
  }
  return count;
}

/**
 * Tag base o evento validado por red (sin evento esperado en el
 * dataLayer): corre las interacciones, da la gracia de tracking y espera el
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
  const verified = fragments.filter((fragment) => networkCallMatches(networkCalls, fragment));
  const hitCount = item.networkMatchAll?.length
    ? countHitsWithAllFragments(networkCalls, item.networkMatchAll)
    : countHitsWithAnyFragment(networkCalls, fragments);
  if (item.expectHits !== undefined && hitCount !== item.expectHits) {
    throw new Error(
      `Se esperaban ${item.expectHits} hit(s) y llegaron ${hitCount}: revisa si el tag dispara de más (duplicados) o de menos.`
    );
  }
  return { matchedNetworkFragments: verified, hitCount };
}
