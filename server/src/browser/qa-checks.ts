/**
 * Comprobaciones sobre lo observado en una prueba: red, errores de la página y forma del evento.
 */
import type { Page } from 'playwright';
import { isPlatformLibrary } from './live-traffic-guard.js';
import { buildDataLayerMatcher, toSnakeCase } from './datalayer.js';
import type { DataLayerEvent, Interaction, NetworkCall, QaSuiteItem } from './types.js';

/**
 * Texto de cada envío, tal cual y decodificado (GA4 manda `ep.option=comenzar%20a%20estudiar`). GA4 agrupa
 * varios en un POST, uno por línea; la URL lleva lo común a todos.
 */
function hitTexts(call: NetworkCall): string[][] {
  const body = call.body ?? '';
  const lines = body.split(/\r?\n/).filter((line) => line.trim() !== '');
  // Solo un lote lleva un envío por línea; un JSON o un formulario de varias líneas es uno.
  const parts = lines.length > 0 && lines.every((line) => /^[^\s=&]+=/.test(line)) ? lines : [body];
  return parts.map((part) => {
    const raw = `${call.url} ${part}`;
    try {
      return [raw, decodeURIComponent(raw.replace(/\+/g, '%20'))];
    } catch {
      return [raw];
    }
  });
}

export const NOTHING_TO_VALIDATE =
  'La prueba no tiene nada que validar: indica `expectedEvent`, `platformExpectations`, `networkMatch` o `networkMatchAll`.';

/** Si la prueba espera un envío. Sin eso ni un evento, pasaría siempre. */
export const hasNetworkContract = (item: QaSuiteItem): boolean =>
  [item.platformExpectations, item.networkMatch, item.networkMatchAll].some((list) => (list?.length ?? 0) > 0);

export const SENT_BEFORE_ACTION = 'El envío salió antes de la acción de la prueba y no después';

/**
 * Deja que salga lo que la carga aún tiene pendiente antes de la primera acción: un envío suyo que llegara después se
 * contaría como causado por ella. Un sitio que nunca se calma solo se espera hasta el tope.
 */
export async function waitForPageQuiet(page: Page): Promise<void> {
  try {
    await page.waitForLoadState('networkidle', { timeout: 5_000 });
  } catch {
    // Se sigue: la prueba no depende de que el sitio deje de pedir.
  }
  // Muchos sitios retrasan sus tags con un temporizador, que no cuenta como actividad de red.
  const settleMs = Number(process.env.QA_LOAD_SETTLE_MS ?? 3_000);
  const sinceLoad = await page
    .evaluate(() => {
      const { loadEventEnd } = performance.getEntriesByType('navigation')[0] as unknown as { loadEventEnd: number };
      return loadEventEnd > 0 ? performance.now() - loadEventEnd : 0;
    })
    .catch(() => settleMs);
  if (sinceLoad < settleMs) await page.waitForTimeout(settleMs - sinceLoad).catch(() => {});
}

/** Una persona hace estas acciones; esperar o abrir otra página no provoca un evento de clic. */
export const isUserAction = ({ type }: Interaction): boolean => type === 'click' || type === 'fill';

const PAGE_LOAD_EVENT = /^(page_?view|page_?load|session_start|first_visit)$/i;
/** `en=compra` o `"event":"Lead"`: un dato del envío con su valor. */
const FRAGMENT_VALUE = /(?:^|[?&"])([\w.]+)"?\s*[=:]\s*"?([^&"]+)/;
/** Con estos viaja el ID de la cuenta, que también lleva la base. */
const ACCOUNT_KEY = /^(v|tid|id|ti|sdkid|sdk_id|pid|src|cid)$/i;
const ACTION_TRIGGERS = new Set(['click', 'pointerdown', 'submit', 'form-submit', 'change', 'input']);

/** Si el evento del SDK solo puede salir después de que la persona haga algo. */
function startsWithAction(config: Record<string, unknown> | undefined): boolean {
  const isAction = (item: unknown) => ACTION_TRIGGERS.has(String((item as { trigger?: unknown } | null)?.trigger));
  // Un flujo termina después de todos sus pasos: basta con que uno sea una acción.
  if (Array.isArray(config?.steps)) return config.steps.some(isAction);
  const mode = config?.multiTriggerMode;
  if (mode !== undefined && mode !== 'single' && Array.isArray(config?.triggers) && config.triggers.length > 0)
    return mode === 'or' ? config.triggers.every(isAction) : config.triggers.some(isAction);
  return isAction(config);
}

/** Si lo escrito distingue un envío propio de la acción, aunque no nombre el evento: una etiqueta, una categoría, un dato. */
function isOwnHit(values: ReadonlyArray<readonly [key: string, value: string]>, isBase: boolean | undefined): boolean {
  if (values.some(([, value]) => PAGE_LOAD_EVENT.test(value))) return false;
  // Registradas antes de que se anotara si el tag es una base, solo con la cuenta no se sabe.
  return isBase === false || (isBase !== true && values.some(([key]) => !ACCOUNT_KEY.test(key)));
}

/**
 * Lo que la prueba espera como efecto de su acción. Un tag que dispara en todas las páginas ya envió al cargar, y
 * contar ese envío lo aprobaría sin que la acción lo provoque. Queda fuera lo que sí nace al cargar: una base, la
 * vista de página y un evento del SDK que no viene de una acción.
 */
export function expectedFromAction(item: QaSuiteItem): {
  expectations: NonNullable<QaSuiteItem['platformExpectations']>;
  fragments: string[];
} {
  const isFromAction = item.eventConfig ? startsWithAction(item.eventConfig) : item.interactions.some(isUserAction);
  if (!isFromAction) return { expectations: [], fragments: [] };
  const fragments = item.networkMatchAll ?? [];
  const values = fragments.flatMap((fragment) => {
    const [, key, value] = FRAGMENT_VALUE.exec(fragment) ?? [];
    return key && value ? [[key, value] as const] : [];
  });
  return {
    expectations: (item.platformExpectations ?? []).filter(({ event, params = {} }) =>
      event ? !PAGE_LOAD_EVENT.test(event) : isOwnHit(Object.entries(params), item.isBase)
    ),
    fragments: fragments.length > 0 && isOwnHit(values, item.isBase) ? fragments : [],
  };
}

/** Cuántos envíos llevan todos los fragmentos, o alguno. Cada uno cuenta una vez, viaje como viaje. */
export function countHits(
  networkCalls: readonly NetworkCall[],
  fragments: readonly string[],
  mode: 'every' | 'some' = 'every'
): number {
  if (fragments.length === 0) return 0;
  return networkCalls
    .filter((call) => !isPlatformLibrary(call.url, call.resourceType))
    .flatMap(hitTexts)
    .filter((texts) => fragments[mode]((fragment) => texts.some((text) => text.includes(fragment)))).length;
}

export async function waitForNetworkMatch(
  networkCalls: NetworkCall[],
  fragments: string[],
  timeoutMs: number,
  required: string[] = []
): Promise<void> {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    const someHit = fragments.length === 0 || countHits(networkCalls, fragments, 'some') > 0;
    // Tienen que viajar en el mismo envío: el evento en uno y el parámetro en otro no prueba nada.
    const allHit = required.length === 0 || countHits(networkCalls, required) > 0;
    if (someHit && allHit) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(
    `No se vio ningún envío a ${[...fragments, ...required].join(' ni a ')} en ${timeoutMs / 1000} segundos: el tag no disparó.`
  );
}

/**
 * Errores de la página y requests fallidos, como evidencia del resultado.
 *
 * Por qué no hacen fallar por sí solos: el sitio puede tener errores de
 * terceros ajenos al tag (un script del vendor, CORS), así que un fallo por eso
 * sería un falso negativo. Sí se usan para explicar un fallo: un tag roto
 * (TypeError) o un request bloqueado al dominio de la plataforma dicen mucho
 * más que "no se vio el evento".
 */
/** Separa el error de Playwright del detalle de la página que se le agrega. */
export const PAGE_PROBLEMS_SEPARATOR = ' Además: ';

export function describePageProblems(pageErrors: string[], failedRequests: string[], item: QaSuiteItem): string {
  const partes: string[] = [];
  const dominios = redDominios(item);
  const requestClave = failedRequests.find((line) => dominios.some((dominio) => line.includes(dominio)));
  if (requestClave) {
    partes.push(`un envío a la plataforma falló: ${requestClave}`);
  } else if (failedRequests.length > 0) {
    // Sin dominio en la spec (el item se valida por `en=`/`ep.*`, que viajan en
    // el CUERPO del POST): si el hit salió y la request quedó abortada, su
    // cuerpo no se puede leer y por eso el evento no aparece — decir "la
    // tag no disparó" ahí es engañoso. Se nombran los hosts para que se
    // entienda que el hit pudo haber salido.
    const hosts = [
      ...new Set(
        failedRequests.map((line) => line.split(' ')[1]?.split('?')[0] ?? '').filter((host) => host.length > 0)
      ),
    ].slice(0, 3);
    partes.push(
      `${failedRequests.length} pedido(s) se cortaron antes de terminar${hosts.length > 0 ? ` (${hosts.join(', ')})` : ''}. Si el envío salió por ahí, su contenido no se puede leer y el evento no se ve, pero eso no significa que el tag no se haya disparado`
    );
  }
  if (pageErrors.length > 0) partes.push(`errores de JS en la página: ${pageErrors.slice(0, 3).join(' | ')}`);
  if (partes.length === 0) return '';
  return `${PAGE_PROBLEMS_SEPARATOR}${partes.join('; ')}.`;
}

/** Dominios/fragmentos de dominio de los fragmentos de red del item (para ubicar el request que falló). */
function redDominios(item: QaSuiteItem): string[] {
  const fragmentos = [...(item.networkMatch ?? []), ...(item.networkMatchAll ?? [])];
  return fragmentos.filter((fragmento) => /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(fragmento));
}

/**
 * Valida la forma del evento del SDK contra el `eventConfig` del item: nombre en
 * snake_case igual al configurado y cada parámetro declarado con valor. Devuelve
 * el motivo del fallo, o `null` si está bien. Las claves de `event_data` que no
 * están declaradas se devuelven aparte como aviso (`payloadWarnings`), porque
 * puede haber datos legítimos que el config no declara.
 */
export function describePayloadProblem(
  observed: DataLayerEvent[],
  item: QaSuiteItem
): { problem: string; warnings: string[] } | null {
  const config = item.eventConfig as
    { name?: unknown; parameters?: Array<{ key?: unknown; name?: unknown; paramType?: unknown }> } | undefined;
  if (!config || typeof config.name !== 'string') return null;
  const matcher = buildDataLayerMatcher(item.expectedEvent, item.eventConfig);
  const entries = observed.filter((candidate) =>
    typeof matcher === 'string'
      ? candidate.event === matcher
      : candidate.event === matcher.event && candidate.event_name === matcher.eventName
  );
  if (entries.length === 0) return null;

  const esperado = toSnakeCase(config.name);
  const otherName = entries.find((entry) => entry.event_name !== esperado);
  if (otherName) {
    return {
      problem: `El evento llegó con el nombre "${String(otherName.event_name)}" y su configuración espera "${esperado}".`,
      warnings: [],
    };
  }

  const declarados = (config.parameters ?? [])
    // Igual que el SDK: sin tipo, el parámetro va en event_data.
    .filter(
      (parametro) => !parametro.paramType || parametro.paramType === 'event_data' || parametro.paramType === 'other'
    )
    .map((parametro) => parametro.key ?? parametro.name)
    .map((name) => (typeof name === 'string' ? name : ''))
    .filter((name) => name.length > 0);
  // Todos los envíos del evento, no solo el primero: basta uno sin datos para que mida mal.
  const sent = entries.map((entry) => (entry.event_data ?? {}) as Record<string, unknown>);
  const vacios = declarados.filter((name) => sent.some((data) => (data[name] ?? '') === ''));
  if (vacios.length > 0) {
    return {
      problem: `El evento llegó sin valor en estos parámetros: ${vacios.join(', ')}.`,
      warnings: [],
    };
  }

  const warnings = [...new Set(sent.flatMap((data) => Object.keys(data)))].filter((key) => !declarados.includes(key));
  return warnings.length > 0 ? { problem: '', warnings } : null;
}
