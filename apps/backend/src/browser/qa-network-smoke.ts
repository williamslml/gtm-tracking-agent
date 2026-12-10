/**
 * Validación por red de etiquetas base y de eventos medidos por sus hits (modo smoke del QA).
 */
import type { Page } from 'playwright';
import type { NetworkCall, QaSuiteItem } from './types.js';
import { waitForNetworkMatch } from './qa-checks.js';
import { runInteractionsWithSdkReady } from './qa-interactions.js';

/**
 * Modo smoke para **etiquetas base** (ver ARCHITECTURE.md 12.8): una base (Google
 * Tag de GA4/Ads/Floodlight, pixel de Meta/TikTok, UET, Clarity) no emite
 * ningún evento al dataLayer, así que no se puede validar con el matcher de
 * eventos — lo que se valida es que la página dispare un request al dominio de
 * la plataforma. Los requests ya se capturan en `networkCalls`.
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
export function networkCallMatches(networkCalls: NetworkCall[], fragment: string): boolean {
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
export function countHitsWithAllFragments(networkCalls: NetworkCall[], fragments: string[]): number {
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
export function countHitsWithAnyFragment(networkCalls: NetworkCall[], fragments: string[]): number {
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
 * Etiqueta base o evento validado por red (sin evento esperado en el
 * dataLayer): corre las interacciones, da la gracia de tracking y espera el
 * request de la plataforma. Devuelve la evidencia (fragmentos vistos y conteo de
 * hits) o lanza si no llegó o si el conteo no es el esperado.
 */
export async function runNetworkSmoke(
  page: Page,
  item: QaSuiteItem,
  networkCalls: NetworkCall[],
  defaultTimeoutMs: number
): Promise<{ matchedNetworkFragments: string[]; hitCount: number }> {
  // Un tag de EVENTO validado por red (el evento lo dispara el SDK, ej.
  // GA4) necesita que las interacciones corran ANTES de esperar el
  // request: sin esto el click se pierde porque el motor del SDK todavía
  // no tiene el listener, y el smoke mode fallaba siempre con "la
  // etiqueta base no disparó" (hallazgo real 2026-09-18 al validar el tag
  // de GA4). Con `eventConfig` se espera además el registro del tag.
  if (item.interactions.length > 0) {
    await runInteractionsWithSdkReady(page, item, item.interactions, defaultTimeoutMs);
  }

  // Gracia para la capa de tracking: los tags de plataforma emiten su hit
  // unos cientos de ms DESPUÉS del evento (y algunos, como TikTok o
  // LinkedIn, recién cuando el pixel termina de cargar). Sin esta espera el
  // item cerraba antes y la verificación por plataforma veía "no hay hit"
  // aunque el tag hubiera disparado (bug real, 2026-09-19: el mismo click
  // detectaba GA4/TikTok/LinkedIn al medirlo por fuera del runner).
  // `QA_TRACKING_GRACE_MS=0` lo apaga.
  const trackingGraceMs = Number(process.env.QA_TRACKING_GRACE_MS ?? 1500);
  if (trackingGraceMs > 0) {
    await page.waitForTimeout(trackingGraceMs);
  }

  // El re-disparo determinista del evento vive en `finalizeQaItem` (una sola
  // implementación, con reintentos, espera de asentado y logging).
  // Ventana propia (más larga que la de un elemento del DOM): el hit de una
  // etiqueta de plataforma puede salir recién después de la navegación del
  // click y viajar agrupado con otros hits, así que 5s quedaba corto y el
  // item aparecía como fallo intermitente.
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
      `Se esperaban ${item.expectHits} hit(s) y llegaron ${hitCount}: revisa si la etiqueta dispara de más (duplicados) o de menos.`
    );
  }
  return { matchedNetworkFragments: verified, hitCount };
}
