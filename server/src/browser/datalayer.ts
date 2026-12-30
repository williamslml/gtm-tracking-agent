/**
 * Lectura y espera de eventos de window.dataLayer durante el QA. Se espera el evento en sí, no un
 * tiempo fijo, para que funcione también en una SPA.
 *
 * El SDK (sdk/tracking-sdk.js, `dispatch()`) envía todo evento como un tipo genérico y un nombre:
 * `track()` → `{event: 'custom.track', event_name, event_data}`,
 * `ecommerce()` → `{event: 'ecommerce.track', event_name, event_data, ecommerce}`,
 * con `event_name = toSnakeCase(config.name)`. Comparar solo `entry.event` daría un falso positivo con
 * cualquier otro evento del sitio, así que `buildDataLayerMatcher` compara los dos valores.
 */
import type { BrowserContext, Page } from 'playwright';
import type { DataLayerEvent } from './types.js';
import { SDK_SNAPSHOT, type SdkSnapshot } from './sdk-watch.js';

// globalThis, no `window`: estas funciones se serializan y corren dentro de
// la página (contexto DOM real), pero el proyecto no incluye la lib "dom" de
// TypeScript: globalThis evita depender de ese tipo.
async function readCurrentDataLayer(page: Page): Promise<DataLayerEvent[]> {
  return page.evaluate(() => (globalThis as unknown as { dataLayer?: DataLayerEvent[] }).dataLayer ?? []);
}

/**
 * dataLayer de cada documento que empezó a descargarse, por su hora de inicio. Un clic en un enlace
 * dispara el evento y cambia de página: sin esto, el evento desaparece antes de que la prueba lo lea.
 */
const leavingDocuments = new WeakMap<Page, Map<number, { entries: DataLayerEvent[]; sdk: SdkSnapshot | null }>>();

const REMEMBER = '__qaRememberDataLayer';

/**
 * Lo entrega la propia página al irse: Chromium no responde a `evaluate` mientras hay una navegación
 * pendiente. Repite hasta descargarse, porque los tags pueden agregar datos en ese lapso.
 */
export async function rememberDataLayerOnLeave(context: BrowserContext, page: Page): Promise<void> {
  const documents = new Map<number, { entries: DataLayerEvent[]; sdk: SdkSnapshot | null }>();
  leavingDocuments.set(page, documents);
  await context.exposeBinding(REMEMBER, ({ frame }, id: number, entries: DataLayerEvent[], sdk: SdkSnapshot | null) => {
    if (frame === page.mainFrame()) documents.set(id, { entries, sdk });
  });
  await context.addInitScript(
    ([binding, snapshot]) => {
      const scope = globalThis as unknown as Record<string, unknown> & {
        dataLayer?: unknown[];
        addEventListener: (type: string, listener: () => void) => void;
      };
      if (scope.top !== scope.self) return;
      scope.addEventListener('beforeunload', () => {
        const send = () => {
          if (!scope.dataLayer) return;
          const sdk = (scope[snapshot] as (() => unknown) | undefined)?.() ?? null;
          (scope[binding] as (id: number, entries: unknown[], sdk: unknown) => void)(
            performance.timeOrigin,
            [...scope.dataLayer],
            sdk
          );
        };
        send();
        setInterval(send, 100);
      });
    },
    [REMEMBER, SDK_SNAPSHOT] as const
  );
}

/** Lo que dejaron las páginas anteriores. La actual no cuenta: pudo avisar que se iba y no irse. */
async function readPreviousDocuments(page: Page) {
  const documents = leavingDocuments.get(page);
  if (!documents?.size) return [];
  const current = await page.evaluate(() => performance.timeOrigin);
  return [...documents].flatMap(([id, left]) => (id === current ? [] : [left]));
}

async function readPreviousPages(page: Page): Promise<DataLayerEvent[]> {
  return (await readPreviousDocuments(page)).flatMap((left) => left.entries);
}

/** Registros y decisiones del SDK en las páginas anteriores. */
export async function readPreviousSdk(page: Page): Promise<SdkSnapshot[]> {
  const left = await readPreviousDocuments(page).catch(() => []);
  return left.flatMap(({ sdk }) => (sdk ? [sdk] : []));
}

/** Un `goto` de la prueba empieza de nuevo: lo anterior no cuenta para la página que se abre. */
export function forgetPreviousPages(page: Page): void {
  leavingDocuments.get(page)?.clear();
}

export async function readDataLayer(page: Page): Promise<DataLayerEvent[]> {
  const previous = await readPreviousPages(page);
  return [...previous, ...(await readCurrentDataLayer(page))];
}

/**
 * Qué se espera en el dataLayer: el par `{event, eventName}` es exactamente lo que deja `dispatch()` del SDK.
 * Un string es un evento sin `eventConfig` y vale de dos formas: como `entry.event` (un push propio del sitio)
 * o como `event_name` de un evento del SDK (un tag que solo recibe lo que otro contenedor o el sitio envían).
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
 * Arma el matcher a partir del `qaSpec` de un pendiente: con `eventConfig` (el evento lo genera el SDK)
 * compara el par tipo y nombre que empuja `dispatch()`; sin él (el evento ya existía en el sitio)
 * busca `expectedEvent` con cualquiera de sus dos formas (ver `DataLayerMatcher`).
 */
export function buildDataLayerMatcher(expectedEvent: string, eventConfig?: Record<string, unknown>): DataLayerMatcher {
  const name = typeof eventConfig?.name === 'string' ? eventConfig.name : '';
  if (!eventConfig || !name) return expectedEvent;
  // Un flujo puede enviar otro evento cuando vence sin terminar: si la prueba espera ese, se busca ese.
  const otherwise = (eventConfig.otherwise as { name?: unknown } | undefined)?.name;
  if (typeof otherwise === 'string' && otherwise && toSnakeCase(otherwise) === toSnakeCase(expectedEvent)) {
    return { event: 'custom.track', eventName: toSnakeCase(otherwise) };
  }
  return {
    event: eventConfig.eventType === 'ecommerce' ? 'ecommerce.track' : 'custom.track',
    eventName: toSnakeCase(name),
  };
}

export async function waitForDataLayerEvent(page: Page, matcher: DataLayerMatcher, timeoutMs = 5000): Promise<void> {
  const leftBehind = async () => (await readPreviousPages(page)).some((entry) => matchesEntry(entry, matcher));
  if (await leftBehind()) return;
  const arrival = page.waitForFunction(
    (expected: DataLayerMatcher) =>
      ((globalThis as unknown as { dataLayer?: DataLayerEvent[] }).dataLayer ?? []).some((entry) =>
        typeof expected === 'string'
          ? entry.event === expected ||
            ((entry.event === 'custom.track' || entry.event === 'ecommerce.track') && entry.event_name === expected)
          : entry.event === expected.event && entry.event_name === expected.eventName
      ),
    matcher,
    { timeout: timeoutMs, polling: 100 }
  );
  try {
    await arrival;
  } catch (error) {
    if (!(error instanceof Error) || error.name !== 'TimeoutError') throw error;
    // La página pudo cambiar durante la espera.
    if (await leftBehind()) return;
    const name = typeof matcher === 'string' ? matcher : matcher.eventName;
    throw new Error(
      `Timeout: el evento "${name}" no llegó al dataLayer en ${timeoutMs / 1000} segundos. Si la página tarda en mostrarlo, agrega una espera (wait) a las acciones.`,
      { cause: error }
    );
  }
}

/** Mismo criterio que `buildDataLayerMatcher`, aplicado a una entrada ya leída. */
export function matchesDataLayerEntry(
  entry: DataLayerEvent,
  expectedEvent: string,
  eventConfig?: Record<string, unknown>
): boolean {
  return matchesEntry(entry, buildDataLayerMatcher(expectedEvent, eventConfig));
}

function matchesEntry(entry: DataLayerEvent, matcher: DataLayerMatcher): boolean {
  if (typeof matcher === 'string') {
    return (
      entry.event === matcher ||
      ((entry.event === 'custom.track' || entry.event === 'ecommerce.track') && entry.event_name === matcher)
    );
  }
  return entry.event === matcher.event && entry.event_name === matcher.eventName;
}
