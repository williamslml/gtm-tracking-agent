/** Que el evento esté en el dataLayer lo aprueba solo si lo envió la configuración que se prueba. */
import type { Page } from 'playwright';
import { buildDataLayerMatcher, readPreviousSdk, toSnakeCase } from './datalayer.js';
import { SDK_SNAPSHOT, type SdkSnapshot } from './sdk-watch.js';

export const NOT_EMITTED_BY_CONFIG = 'El evento llegó al dataLayer, pero no lo envió la configuración probada';
export const UNATTRIBUTABLE = 'No se puede confirmar quién envió el evento';

/** Lo que decide cuándo y con qué nombre sale un evento. */
const DECIDING_KEYS = [
  'name',
  'eventType',
  'trigger',
  'selector',
  'selectorText',
  'selectorHref',
  'filters',
  'steps',
  'triggers',
  'multiTriggerMode',
  'when',
  'otherwise',
];

/** Sin lo que no cambia nada: vacíos, filtros apagados y el orden de las claves. */
function normalize(value: unknown): unknown {
  if (value === null || value === '') return undefined;
  if (Array.isArray(value)) return value.length > 0 ? value.map(normalize) : undefined;
  if (typeof value !== 'object') return value;
  const record = value as Record<string, unknown>;
  if (record.enabled === false) return undefined;
  const entries = Object.keys(record)
    .sort()
    .map((key) => [key, normalize(record[key])] as const)
    .filter(([, item]) => item !== undefined);
  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

function differences(expected: Record<string, unknown>, registered: Record<string, unknown>): string[] {
  const read = (config: Record<string, unknown>, key: string) => {
    const value = config[key];
    if ((key === 'eventType' && value === 'track') || (key === 'multiTriggerMode' && value === 'single'))
      return undefined;
    return JSON.stringify(normalize(value));
  };
  return DECIDING_KEYS.filter((key) => read(expected, key) !== read(registered, key));
}

async function snapshots(page: Page): Promise<SdkSnapshot[]> {
  // Mientras la página cambia no responde: se vuelve a leer en el siguiente intento.
  const current = await page
    .evaluate((name) => (globalThis as unknown as Record<string, (() => unknown) | undefined>)[name]?.(), SDK_SNAPSHOT)
    .catch(() => undefined);
  return [...(await readPreviousSdk(page)), current as SdkSnapshot | undefined].filter(
    (snapshot): snapshot is SdkSnapshot => Boolean(snapshot)
  );
}

/**
 * `null` si el evento es de la configuración, o si no es un evento del SDK (uno del código del sitio o nativo
 * no tiene `eventConfig`). Espera: otro puede enviar el mismo nombre antes que la configuración probada.
 */
export async function attributionProblem(
  page: Page,
  eventConfig: Record<string, unknown> | undefined,
  expectedEvent: string,
  timeoutMs: number
): Promise<string | null> {
  const matcher = buildDataLayerMatcher(expectedEvent, eventConfig);
  if (!eventConfig || typeof matcher === 'string') return null;
  const id = eventConfig.id;
  if (typeof id !== 'string' || id === '') return `${UNATTRIBUTABLE}: el eventConfig no tiene "id".`;
  // El aviso de un flujo vencido queda anotado como vencimiento, no como envío.
  const wanted = matcher.eventName === toSnakeCase(String(eventConfig.name)) ? 'emitted' : 'expired';

  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const seen = await snapshots(page);
    const registered = seen.flatMap((snapshot) => snapshot.registered).filter((config) => config.id === id);
    const other = registered.map((config) => differences(eventConfig, config)).find((keys) => keys.length > 0);
    if (other) {
      return `${UNATTRIBUTABLE}: la página registró con el id "${id}" una configuración que no coincide (${other.join(', ')}). Puede ser otro tag u otro código con el mismo id, o un eventConfig distinto del que lleva el tag.`;
    }
    const notes = seen.flatMap((snapshot) => snapshot.trace ?? []).filter((note) => note.id === id);
    if (registered.length > 0 && notes.some((note) => note.reason === wanted)) return null;

    if (Date.now() >= deadline) {
      if (!seen.some((snapshot) => snapshot.trace)) {
        return `${UNATTRIBUTABLE}: el SDK de la página no informa qué configuración envió cada evento (le falta getTrace, de la versión 2.2.0 en adelante).`;
      }
      const why =
        registered.length === 0
          ? `la página no registró el id "${id}"`
          : `"${id}" se registró pero no lo envió${notes.length > 0 ? ` (última decisión del SDK: ${notes.at(-1)!.reason})` : ''}`;
      return `${NOT_EMITTED_BY_CONFIG}: ${why}. Otro tag o el código del sitio envían el mismo nombre.`;
    }
    await page.waitForTimeout(100);
  }
}
