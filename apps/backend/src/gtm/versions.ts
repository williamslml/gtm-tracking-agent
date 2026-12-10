/**
 * Higiene de versiones del contenedor (pedido explícito del usuario,
 * 2026-09-19: "tiene que borrar todas las versiones basuras de GTM").
 *
 * El problema es real y lo genera el propio QA: cada corrida llama a
 * `gtm_create_version` (la versión es lo que sirve el environment `latest` para
 * verificar el item, ver ARCHITECTURE.md 7.2) y el contenedor acumula **decenas**
 * de versiones que nadie va a publicar ni a mirar. Sin limpieza, el contenedor de
 * prueba queda lleno de basura y la lista de versiones deja de ser útil.
 *
 * Regla: se conserva **la versión publicada (live)** — nunca se toca —, todas
 * las que figuren en `publish_history` (destinos de rollback) y las
 * `keep` más nuevas (default 5, para poder comparar la corrida actual y las
 * anteriores). Todo lo demás sin publicar se borra. Es idempotente y tolerante a
 * fallos: si una versión no se puede borrar (por ejemplo porque GTM la considera
 * en uso), se sigue con la siguiente en vez de romper la corrida.
 */
import { getGtmClient, getProperty } from './client.js';
import { listPublishedVersionIds } from './publish-history.js';
import { childLogger } from '../lib/logger.js';

const log = childLogger('gtm.versions');

/** Cuántas versiones recientes se conservan además de la publicada. */
export const KEEP_VERSIONS_DEFAULT = 5;

export interface PruneVersionsResult {
  borradas: string[];
  conservadas: string[];
  errores: number;
  /** Versiones que quedaron sin borrar por cuota agotada (se retoman después). */
  pendientes: number;
}

/** Pausa entre borrados: la API de GTM tiene cuota por minuto. */
const RITMO_MS = 120;

export async function pruneJunkVersions(
  propertyAlias: string,
  options: { keep?: number } = {}
): Promise<PruneVersionsResult> {
  const keep = Math.max(0, options.keep ?? KEEP_VERSIONS_DEFAULT);
  const client = getGtmClient();
  const property = await getProperty(propertyAlias);

  const versions = await client.listVersions(property);
  // Falla CERRADO: la versión publicada no se puede tocar nunca. Si no se pudo
  // averiguar cuál es (fallo transitorio de red), se aborta la poda en vez de
  // arriesgarse a borrarla (auditoría 2026-09-19: antes quedaba `liveId = ''` y
  // sólo la negativa de GTM a borrar la live evitaba el desastre).
  const live = await client.getLiveVersion(property).catch((error) => {
    log.warn({ err: error, propertyAlias }, 'no se pudo leer la versión publicada: se omite la limpieza');
    return null;
  });
  const liveId = String(live?.containerVersionId ?? '');
  if (!liveId) return { borradas: [], conservadas: [], errores: 0, pendientes: versions.length };

  // Los ids de versión son numéricos y crecen: ordenar por id descendente deja
  // las más nuevas primero.
  const ordenadas = [...versions].sort(
    (a, b) => Number(b.containerVersionId ?? 0) - Number(a.containerVersionId ?? 0)
  );
  // Todo lo publicado alguna vez es destino de rollback: no se borra. Si la
  // consulta falla, la excepción corta la poda antes de borrar nada.
  const publicadas = await listPublishedVersionIds(propertyAlias);
  const conservar = new Set<string>(
    [
      liveId,
      ...ordenadas.slice(0, keep).map((version) => String(version.containerVersionId ?? '')),
      ...ordenadas.map((version) => String(version.containerVersionId ?? '')).filter((id) => publicadas.has(id)),
    ].filter(Boolean)
  );

  const borradas: string[] = [];
  let errores = 0;
  let pendientes = 0;
  for (const version of ordenadas) {
    const id = String(version.containerVersionId ?? '');
    if (!id || conservar.has(id)) continue;
    try {
      await client.deleteVersion(property, id);
      borradas.push(id);
      // Ritmo: borrar decenas de versiones seguidas agota la cuota por minuto de
      // la API de GTM (verificado: 74 versiones acumuladas de las corridas de QA).
      await new Promise((resolve) => setTimeout(resolve, RITMO_MS));
    } catch (error) {
      // Cuota agotada: se corta acá y se sigue en la próxima corrida (la poda es
      // idempotente). Cualquier otro error se cuenta y se sigue con la siguiente.
      if (/cuota|quota|rate ?limit|429/i.test(String((error as Error)?.message ?? error))) {
        pendientes = ordenadas.length - borradas.length - conservar.size;
        break;
      }
      errores += 1;
    }
  }

  log.info(
    { propertyAlias, total: versions.length, borradas: borradas.length, conservadas: [...conservar], errores, pendientes },
    'limpieza de versiones del contenedor'
  );
  return { borradas, conservadas: [...conservar], errores, pendientes };
}
