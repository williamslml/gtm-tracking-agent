/**
 * Novedades de cada versión del SDK (`sdk/changelog.json`). La misma lista sirve para el
 * aviso del plugin, el de la vista previa de GTM y el anuncio en GitHub.
 */
import { z } from 'zod';
import changelog from '../../../sdk/changelog.json' with { type: 'json' };
import { compareVersions, sdkRelease } from './sdk-release.js';

const VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,4}$/;

export interface SdkNews {
  version: string;
  /** `recommended` corrige algo que puede hacer perder eventos; `optional` solo agrega funciones. */
  level: 'recommended' | 'optional';
  note: string;
}

export const sdkNews = () => changelog.versions as SdkNews[];

/** Qué gana un sitio al pasar de una versión a otra. */
export function newsBetween(
  installed: string,
  target: string,
  news: readonly SdkNews[] = sdkNews()
): Pick<SdkNews, 'level'> & { reasons: string[] } {
  const pending = news.filter(
    ({ version }) => compareVersions(version, installed) > 0 && compareVersions(version, target) <= 0
  );
  const recommended = pending.filter(({ level }) => level === 'recommended');
  return {
    level: recommended.length > 0 ? 'recommended' : 'optional',
    reasons: (recommended.length > 0 ? recommended : pending).map(({ note }) => note),
  };
}

const remoteSchema = z.object({
  versions: z
    .array(z.object({ version: z.string().regex(VERSION) }))
    .min(1)
    .max(500),
});
const LOOKUP_MS = 5_000;

/**
 * Última versión anunciada en GitHub, para saber si el plugin quedó atrás. Solo se usa el número:
 * el archivo que se instala sigue siendo el del commit exacto que trae el plugin.
 */
export async function latestSdkVersion(fetcher: typeof fetch = fetch): Promise<string | null> {
  try {
    const response = await fetcher(`https://cdn.jsdelivr.net/gh/${sdkRelease().repository}@main/sdk/changelog.json`, {
      signal: AbortSignal.timeout(LOOKUP_MS),
      redirect: 'error',
    });
    if (!response.ok) return null;
    const { versions } = remoteSchema.parse(await response.json());
    return versions
      .map(({ version }) => version)
      .sort(compareVersions)
      .at(-1)!;
  } catch {
    return null;
  }
}
