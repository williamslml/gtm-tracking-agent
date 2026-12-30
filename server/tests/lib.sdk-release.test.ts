/** Versión del SDK que instala el plugin: dirección exacta, integridad y origen de un tag. */
import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  readSdkSource,
  requirePublishedSdk,
  sdkRelease,
  sdkUrl,
  setSdkReleaseForTests,
} from '../src/config/sdk-release.js';
import manifest from '../src/config/sdk-release.json' with { type: 'json' };

const content = 'window.tracker={}';
const release = {
  repository: 'prueba/sdk',
  commit: 'a'.repeat(40),
  version: '2.1.0',
  file: 'tracking-sdk.min.js',
  integrity: `sha384-${createHash('sha384').update(content).digest('base64')}`,
};
const url =
  'https://cdn.jsdelivr.net/gh/prueba/sdk@aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/sdk/releases/2.1.0/tracking-sdk.min.js';
const responds = (body: BodyInit | null, init?: ResponseInit) =>
  vi.fn<typeof fetch>(async () => new Response(body, init));

beforeEach(() => setSdkReleaseForTests(release));
afterEach(() => setSdkReleaseForTests(null));

describe('archivo de versión', () => {
  it('trae versión exacta e integridad sha384', () => {
    setSdkReleaseForTests(null);
    expect(sdkRelease()).toEqual(manifest);
    expect(manifest.version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(manifest.integrity).toMatch(/^sha384-[A-Za-z0-9+/]{64}$/);
  });

  it('la dirección es de jsDelivr con el commit exacto; sin commit no hay dirección', () => {
    expect(sdkUrl()).toBe(url);
    expect(sdkUrl({ ...release, commit: null })).toBeNull();
  });
});

describe('requirePublishedSdk', () => {
  it('sin commit falla antes de salir a la red', async () => {
    setSdkReleaseForTests({ ...release, commit: null });
    const fetcher = responds(content);
    await expect(requirePublishedSdk(fetcher)).rejects.toMatchObject({
      code: 'CONFIG_ERROR',
      message: expect.stringContaining('todavía no está publicado'),
    });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('acepta los mismos bytes, no sigue redirecciones y no vuelve a descargarlos', async () => {
    const fetcher = responds(content);
    expect(await requirePublishedSdk(fetcher)).toEqual({ url, integrity: release.integrity, version: '2.1.0' });
    await requirePublishedSdk(fetcher);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher).toHaveBeenCalledWith(
      url,
      expect.objectContaining({ redirect: 'error', signal: expect.any(AbortSignal) })
    );
  });

  it('rechaza bytes distintos, y un rechazo no queda como comprobado', async () => {
    await expect(requirePublishedSdk(responds(`${content} `))).rejects.toThrow(/no coincide/);
    await expect(requirePublishedSdk(responds(`${content} `))).rejects.toThrow(/no coincide/);
    await expect(requirePublishedSdk(responds(content))).resolves.toMatchObject({ url });
  });

  it.each([
    ['una versión sin publicar', responds(null, { status: 404 }), /2\.1\.0 del SDK todavía no está publicada/],
    ['un error de jsDelivr', responds(null, { status: 503 }), /respondió 503/],
    [
      'un fallo de red',
      vi.fn<typeof fetch>(async () => Promise.reject(new TypeError('fetch failed'))),
      /No se pudo descargar/,
    ],
  ])('explica %s y aclara que no cambió nada', async (_name, fetcher, message) => {
    const error = await requirePublishedSdk(fetcher).catch((reason: Error) => reason);
    expect(error).toMatchObject({ code: 'CONFIG_ERROR', message: expect.stringMatching(message) });
    expect((error as Error).message).toContain('No se cambió nada en GTM');
  });
});

describe('readSdkSource', () => {
  const tag = (src: string) => `<script>var e=document.createElement("script");e.src="${src}";</script>`;

  it.each([
    ['la versión actual', url, { kind: 'current', url, version: '2.1.0' }],
    ['otra versión propia', url.replace('2.1.0', '2.0.0'), { kind: 'other-version', version: '2.0.0' }],
    [
      'la misma versión en otro commit',
      url.replaceAll('a'.repeat(40), 'b'.repeat(40)),
      { kind: 'other-version', version: '2.1.0' },
    ],
    [
      'otro archivo del mismo repositorio',
      url.replace('sdk/releases/2.1.0', 'otra'),
      { kind: 'other-origin', version: null },
    ],
    ['un servidor propio', 'https://sdk.ejemplo.com/sdk/v1/tracking-sdk.js', { kind: 'other-origin', version: null }],
    [
      'un repositorio ajeno con nombre parecido',
      url.replace('prueba/sdk@', 'prueba/sdk-falso@'),
      { kind: 'other-origin', version: null },
    ],
    ['la dirección propia con algo agregado', `${url}?v=1`, { kind: 'other-version' }],
  ])('reconoce %s', (_name, src, expected) => {
    expect(readSdkSource(tag(src))).toMatchObject(expected);
  });

  it('sin una dirección del SDK no inventa una', () => {
    expect(readSdkSource('<script>console.log(1)</script>')).toEqual({
      kind: 'other-origin',
      url: null,
      version: null,
    });
  });
});
