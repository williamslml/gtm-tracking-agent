/**
 * Lanzamientos firmados del SDK simulados para las pruebas de «Actualizar SDK»: llaves Ed25519 de prueba, un paquete
 * (archivos y manifiesto) con firma válida y un servidor falso de lanzamientos con la forma de la API de GitHub Releases.
 * Nunca hay red: el servidor es una función `fetch`.
 */
import { createHash, generateKeyPairSync, sign, type KeyObject } from 'node:crypto';

export const SOURCE_URL = 'https://api.github.com/repos/example/gtm-tracking-agent/releases?per_page=30';
export const sha256 = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');

export type TestKeys = { id: string; privateKey: KeyObject; publicKey: KeyObject; publicBase64: string; trusted: Array<{ id: string; key: KeyObject }> };

export function newKeys(id = 'gtm-agent-sdk-test'): TestKeys {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const x = (publicKey.export({ format: 'jwk' }) as { x: string }).x;
  return { id, privateKey, publicKey, publicBase64: Buffer.from(x, 'base64url').toString('base64'), trusted: [{ id, key: publicKey }] };
}

export type ReleaseOptions = {
  version?: string;
  minAppVersion?: string;
  notes?: string[];
  /** Cambia un archivo DESPUÉS de calcular el manifiesto (el manifiesto sigue declarando el original). */
  tamperFile?: string;
  /** Tamaño real distinto del declarado. */
  padFile?: string;
};

export function makeRelease({ version = '9.9.9', minAppVersion = '0.1.0', notes = ['Mejora del motor de eventos.'], tamperFile, padFile }: ReleaseOptions = {}) {
  const names = ['tracking-sdk.js', 'tracker-qa.js'];
  const original = new Map(names.map((name) => [name, `/*! gtm-agent-tracking-sdk ${version} ${name} */\n(function(){window.__sdk_${name.replace(/\W/g, '_')}='${version}'})();\n`]));
  const manifest = {
    schema: 1,
    version,
    files: names.map((name) => ({ name, sha256: sha256(original.get(name)!), bytes: Buffer.byteLength(original.get(name)!) })),
    minAppVersion,
    notes,
  };
  const manifestJson = `${JSON.stringify(manifest, null, 2)}\n`;
  const served = new Map(original);
  // Mismo tamaño, otro contenido: solo el SHA-256 lo delata.
  if (tamperFile) served.set(tamperFile, original.get(tamperFile)!.replace(/='(\d+\.\d+\.\d+)'/, (_all, v: string) => `='${v.slice(0, -1)}${(Number(v.slice(-1)) + 1) % 10}'`));
  if (padFile) served.set(padFile, `${original.get(padFile)!}${' '.repeat(10)}`);
  const files = names.map((name) => ({ name, content: original.get(name)! }));
  return { version, manifest, manifestJson, files, served, bundle: { version, files, manifest, manifestJson, source: 'release' as const } };
}

export function signatureFor(manifestJson: string, keys: TestKeys, overrides: Record<string, unknown> = {}): string {
  const signature = sign(null, Buffer.from(manifestJson), keys.privateKey).toString('base64');
  return JSON.stringify({ keyId: keys.id, algorithm: 'ed25519', signature, ...overrides });
}

type ServedRelease = {
  tag: string;
  assets: Record<string, string>;
  draft?: boolean;
  prerelease?: boolean;
};

export type FakeServerOptions = {
  releases: ServedRelease[];
  /** Pedidos que no responden hasta que se aborta la señal (prueba de tiempo agotado). */
  hang?: (url: string) => boolean;
  /** Los archivos se sirven por una redirección a otro host. */
  redirectAssetsTo?: string;
  /** Respuesta que ignora el tope: tamaño declarado distinto del real. */
  listOverride?: () => Response;
  status?: Record<string, number>;
};

/** Servidor de lanzamientos falso: la lista (API de GitHub) y los archivos (`browser_download_url`). */
export function fakeReleaseServer(options: FakeServerOptions) {
  const calls: string[] = [];
  const assetUrl = (tag: string, name: string) => `https://github.com/example/gtm-tracking-agent/releases/download/${tag}/${name}`;
  const fetchImpl = async (input: string, init: { signal?: AbortSignal } = {}): Promise<Response> => {
    const url = String(input);
    calls.push(url);
    if (options.hang?.(url)) {
      return new Promise<Response>((_, reject) => {
        init.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: init.signal?.reason?.name ?? 'AbortError' })));
      });
    }
    if (options.status?.[url]) return new Response('error', { status: options.status[url] });
    if (url === SOURCE_URL) {
      if (options.listOverride) return options.listOverride();
      return new Response(JSON.stringify(options.releases.map((release) => ({
        tag_name: release.tag,
        draft: release.draft ?? false,
        prerelease: release.prerelease ?? false,
        assets: Object.keys(release.assets).map((name) => ({ name, browser_download_url: assetUrl(release.tag, name) })),
      }))), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    for (const release of options.releases) {
      for (const [name, body] of Object.entries(release.assets)) {
        if (url === assetUrl(release.tag, name)) {
          if (options.redirectAssetsTo) return new Response(null, { status: 302, headers: { location: `${options.redirectAssetsTo}/${release.tag}/${name}` } });
          return new Response(body, { status: 200 });
        }
        if (options.redirectAssetsTo && url === `${options.redirectAssetsTo}/${release.tag}/${name}`) return new Response(body, { status: 200 });
      }
    }
    return new Response('no encontrado', { status: 404 });
  };
  return { fetchImpl, calls, assetUrl };
}

/** Un lanzamiento completo y firmado, listo para el servidor falso. */
export function signedRelease(keys: TestKeys, options: ReleaseOptions & { signatureOverrides?: Record<string, unknown>; signWith?: TestKeys } = {}) {
  const release = makeRelease(options);
  const assets: Record<string, string> = {
    'sdk-manifest.json': release.manifestJson,
    'sdk-manifest.sig.json': signatureFor(release.manifestJson, options.signWith ?? keys, options.signatureOverrides),
    'tracking-sdk.js': release.served.get('tracking-sdk.js')!,
    'tracker-qa.js': release.served.get('tracker-qa.js')!,
  };
  return { release, served: { tag: `sdk-v${release.version}`, assets } };
}
