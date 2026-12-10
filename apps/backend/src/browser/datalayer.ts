/**
 * Lectura y espera de eventos de window.dataLayer durante el QA.
 * Timing en SPAs: se espera el evento en sí, no un tiempo fijo — ver
 * ARCHITECTURE.md, sección 7.4.
 *
 * Cómo se identifica "el evento correcto": el SDK (sdk/tracking-sdk.js,
 * `dispatch()`) despacha todo evento como un tipo genérico + un nombre —
 * `track()` → `{event: 'custom.track', event_name, event_data}`,
 * `ecommerce()` → `{event: 'ecommerce.track', event_name, event_data, ecommerce}` —
 * con `event_name = toSnakeCase(config.name)`. Comparar solo contra
 * `entry.event` era un falso positivo real (cualquier OTRO evento del sitio
 * que dispare mientras se espera hacía pasar la validación): el mismo
 * criterio que ya usa la validación del propio SDK en `startValidatePicker`
 * (`entry.event === dispatchType && entry.event_name === toSnakeCase(name)`,
 * ver sdk/tracking-sdk.js) se espeja acá con `buildDataLayerMatcher`.
 */
import type { Page } from 'playwright';
import type { DataLayerEvent } from './types.js';

// globalThis, no `window`: estas funciones se serializan y corren dentro de
// la página (contexto DOM real), pero el proyecto no incluye la lib "dom" de
// TypeScript (es un backend Node) — globalThis evita depender de ese tipo.
export async function readDataLayer(page: Page): Promise<DataLayerEvent[]> {
  return page.evaluate(() => (globalThis as unknown as { dataLayer?: DataLayerEvent[] }).dataLayer ?? []);
}

/**
 * Qué se espera en el dataLayer: un string compara contra `entry.event`
 * (evento externo, que no empuja el SDK — ej. un `dataLayer.push` que ya
 * existía en el contenedor del cliente); el par `{event, eventName}` es
 * exactamente lo que deja `dispatch()` del SDK.
 */
export type DataLayerMatcher = string | { event: 'custom.track' | 'ecommerce.track'; eventName: string };

/** Mismo algoritmo que `toSnakeCase`/`pickToSnakeCase` del SDK — duplicado a propósito, igual que lo duplica el propio SDK (sdk/tracking-sdk.js). */
export function toSnakeCase(str: string): string {
  if (!str) return '';
  const lower = str.toLowerCase().trim();
  const diacritics = 'àáâãäåòóôõöøèéêëðçìíîïùúûüñšÿýž';
  const ascii = 'aaaaaaooooooeeeeeciiiiuuuunsyyz';
  let result = '';
  let lastWasSeparator = false;
  for (let i = 0; i < lower.length; i++) {
    let ch = lower.charAt(i);
    const idx = diacritics.indexOf(ch);
    if (idx !== -1) ch = ascii.charAt(idx);
    if ((ch >= 'a' && ch <= 'z') || (ch >= '0' && ch <= '9')) {
      result += ch;
      lastWasSeparator = false;
    } else if ((ch === ' ' || ch === '-' || ch === '_') && !lastWasSeparator && result.length > 0) {
      result += '_';
      lastWasSeparator = true;
    }
  }
  if (result.length > 0 && result.charAt(result.length - 1) === '_') {
    result = result.substring(0, result.length - 1);
  }
  return result;
}

/**
 * Arma el matcher a partir del `qaSpec` de un pending item: si hay
 * `eventConfig` (el evento lo genera el SDK, caso normal) se compara el par
 * tipo+nombre real que va a empujar `dispatch()`; si no lo hay (el evento ya
 * existía en el contenedor del cliente, ver el system prompt del chat) se
 * compara el `expectedEvent` crudo contra `entry.event`.
 */
export function buildDataLayerMatcher(
  expectedEvent: string,
  eventConfig?: Record<string, unknown>
): DataLayerMatcher {
  const name = typeof eventConfig?.name === 'string' ? eventConfig.name : '';
  if (!eventConfig || !name) return expectedEvent;
  return {
    event: eventConfig.eventType === 'ecommerce' ? 'ecommerce.track' : 'custom.track',
    eventName: toSnakeCase(name),
  };
}

export async function waitForDataLayerEvent(
  page: Page,
  matcher: DataLayerMatcher,
  timeoutMs = 5000
): Promise<void> {
  await page.waitForFunction(
    (expected: DataLayerMatcher) =>
      ((globalThis as unknown as { dataLayer?: DataLayerEvent[] }).dataLayer ?? []).some((entry) =>
        typeof expected === 'string'
          ? entry.event === expected
          : entry.event === expected.event && entry.event_name === expected.eventName
      ),
    matcher,
    { timeout: timeoutMs, polling: 100 }
  );
}