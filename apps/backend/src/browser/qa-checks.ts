/**
 * Comprobaciones sobre lo observado en una prueba: red, errores de la página y forma del evento.
 */
import { buildDataLayerMatcher, toSnakeCase } from './datalayer.js';
import type { DataLayerEvent, NetworkCall, QaSuiteItem } from './types.js';

export async function waitForNetworkMatch(
  networkCalls: NetworkCall[],
  fragments: string[],
  timeoutMs: number,
  required: string[] = []
): Promise<void> {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    // La comparación tolera la codificación: el cuerpo del POST llega con
    // `%20`/`+` según cómo lo arme la plataforma (GA4 manda
    // `ep.option=comenzar%20a%20estudiar`), así que un spec escrito con el
    // valor "humano" (`ep.option=comenzar a estudiar`) tiene que matchear igual.
    const haystacks = networkCalls.map((call) => {
      const raw = `${call.url} ${call.body ?? ''}`;
      let decoded = raw;
      try {
        decoded = decodeURIComponent(raw.replace(/\+/g, '%20'));
      } catch {
        // `%` mal formado en el body: se compara contra el raw.
      }
      return raw === decoded ? [raw] : [raw, decoded];
    });
    const matches = (fragment: string): boolean =>
      haystacks.some((variants) => variants.some((text) => text.includes(fragment)));
    const someHit = fragments.length === 0 ? true : fragments.some(matches);
    const allHit = required.every(matches);
    if (someHit && allHit) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(
    `No se vio ningún request a ${[...fragments, ...required].join(' ni a ')} en ${timeoutMs} ms: la etiqueta base no disparó.`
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
    partes.push(`un request a la plataforma falló: ${requestClave}`);
  } else if (failedRequests.length > 0) {
    // Sin dominio en la spec (el item se valida por `en=`/`ep.*`, que viajan en
    // el CUERPO del POST): si el hit salió y la request quedó abortada, su
    // cuerpo no se puede leer y por eso el evento no aparece — decir "la
    // etiqueta no disparó" ahí es engañoso. Se nombran los hosts para que se
    // entienda que el hit pudo haber salido.
    const hosts = [
      ...new Set(
        failedRequests
          .map((line) => line.split(' ')[1]?.split('?')[0] ?? '')
          .filter((host) => host.length > 0)
      ),
    ].slice(0, 3);
    partes.push(
      `${failedRequests.length} solicitud(es) se cortaron antes de terminar${hosts.length > 0 ? ` (${hosts.join(', ')})` : ''}. Si el envío salió por ahí, su contenido no se puede leer y el evento no se ve, pero eso no significa que el tag no se haya disparado`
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
    | { name?: unknown; parameters?: Array<{ name?: unknown; paramType?: unknown }> }
    | undefined;
  if (!config || typeof config.name !== 'string') return null;
  const matcher = buildDataLayerMatcher(item.expectedEvent, item.eventConfig);
  const entry = observed.find((candidate) =>
    typeof matcher === 'string'
      ? candidate.event === matcher
      : candidate.event === matcher.event && candidate.event_name === matcher.eventName
  );
  if (!entry) return null;

  const esperado = toSnakeCase(config.name);
  if (entry.event_name !== esperado) {
    return {
      problem: `El evento llegó con event_name "${String(entry.event_name)}" y el EventConfig espera "${esperado}" (snake_case del nombre).`,
      warnings: [],
    };
  }

  const declarados = (config.parameters ?? [])
    .filter((parametro) => parametro.paramType === 'event_data' || parametro.paramType === 'other')
    .map((parametro) => (typeof parametro.name === 'string' ? parametro.name : ''))
    .filter((name) => name.length > 0);
  const data = (entry.event_data ?? {}) as Record<string, unknown>;
  const vacios = declarados.filter((name) => {
    const valor = data[name];
    return valor === undefined || valor === null || valor === '';
  });
  if (vacios.length > 0) {
    return {
      problem: `El evento llegó sin valor en estos parámetros declarados en el EventConfig: ${vacios.join(', ')}.`,
      warnings: [],
    };
  }

  const warnings = Object.keys(data).filter((key) => !declarados.includes(key));
  return warnings.length > 0 ? { problem: '', warnings } : null;
}
