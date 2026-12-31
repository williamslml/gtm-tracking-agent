/**
 * Versión del SDK de tracking que instala el plugin. Repositorio, commit, versión e
 * integridad salen de un archivo propio (`sdk/build.cjs`), nunca de un parámetro.
 */
import { createHash } from 'node:crypto';
import { AppError } from '../lib/errors.js';
import manifest from './sdk-release.json' with { type: 'json' };

export interface SdkRelease {
  repository: string;
  /** Commit que contiene el archivo. null: esta versión todavía no se subió a GitHub. */
  commit: string | null;
  version: string;
  file: string;
  integrity: string;
}

const CDN = 'https://cdn.jsdelivr.net/gh/';
const NOT_READY = 'No se cambió nada en GTM. Mientras tanto puedes crear eventos con tags nativos.';

let release: SdkRelease = manifest;
const verified = new Set<string>();

export const sdkRelease = () => release;
export function setSdkReleaseForTests(replacement: SdkRelease | null): void {
  release = replacement ?? manifest;
  verified.clear();
}

/** Negativo si `a` es anterior a `b`. Solo para versiones X.Y.Z. */
export function compareVersions(a: string, b: string): number {
  const [left, right] = [a, b].map((version) => version.split('.').map(Number)) as [number[], number[]];
  const index = left.findIndex((part, position) => part !== right[position]);
  return index === -1 ? 0 : left[index]! - right[index]!;
}

/** El commit exacto fija el archivo: una rama o una etiqueta se pueden mover. */
export const sdkUrl = ({ repository, commit, version, file }: SdkRelease = release) =>
  commit ? `${CDN}${repository}@${commit}/sdk/releases/${version}/${file}` : null;

/** Descarga el archivo publicado y comprueba que sean los mismos bytes que se construyeron. */
export async function requirePublishedSdk(
  fetcher: typeof fetch = fetch
): Promise<{ url: string; integrity: string; version: string }> {
  const url = sdkUrl();
  if (!url) throw new AppError('CONFIG_ERROR', `El SDK de tracking todavía no está publicado en GitHub. ${NOT_READY}`);
  const { integrity, version } = release;
  if (!verified.has(url)) {
    let response: Response;
    try {
      response = await fetcher(url, { signal: AbortSignal.timeout(15_000), redirect: 'error' });
    } catch {
      throw new AppError('CONFIG_ERROR', `No se pudo descargar el SDK desde jsDelivr para comprobarlo. ${NOT_READY}`);
    }
    if (!response.ok) {
      const reason =
        response.status === 404
          ? `La versión ${version} del SDK todavía no está publicada`
          : `jsDelivr respondió ${response.status}`;
      throw new AppError('CONFIG_ERROR', `${reason}. ${NOT_READY}`);
    }
    const actual = `sha384-${createHash('sha384')
      .update(Buffer.from(await response.arrayBuffer()))
      .digest('base64')}`;
    if (actual !== integrity)
      throw new AppError('CONFIG_ERROR', `El SDK publicado no coincide con el que trae el plugin. ${NOT_READY}`);
    verified.add(url);
  }
  return { url, integrity, version };
}

/** De dónde carga el SDK un tag: la dirección propia, otra versión propia u otro origen (por ejemplo, un servidor propio). */
export function readSdkSource(html: string): {
  kind: 'current' | 'other-version' | 'other-origin';
  url: string | null;
  version: string | null;
} {
  const url = /["'](https:\/\/[^"'\s]*tracking-sdk[^"'\s]*\.js[^"'\s]*)["']/.exec(html)?.[1] ?? null;
  if (url && url === sdkUrl()) return { kind: 'current', url, version: release.version };
  const version = url?.startsWith(`${CDN}${release.repository}@`)
    ? /^[^/]+\/sdk\/releases\/(\d+\.\d+\.\d+)\//.exec(url.slice(CDN.length + release.repository.length + 1))?.[1]
    : null;
  if (url && version) return { kind: 'other-version', url, version };
  return { kind: 'other-origin', url, version: null };
}
