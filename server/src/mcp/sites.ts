/**
 * Qué direcciones abre el navegador sin preguntar: las de las propiedades
 * registradas. Las demás las confirma la persona, porque lo que va en una
 * dirección le llega a ese sitio y la elige el modelo, que lee texto ajeno.
 */
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { listContainerRoles, normalizeHost } from '../gtm/container-roles.js';
import { listProperties } from '../gtm/property-registry.js';
import { dialogText } from '../lib/dialog.js';
import { AppError } from '../lib/errors.js';
import { isPublicSuffix } from '../lib/public-suffix.js';
import { askInTurn } from './ask.js';
import type { ToolContext } from './tool.js';

const confirmed = new WeakMap<McpServer, Set<string>>();

async function ownHosts(): Promise<string[]> {
  const properties = await listProperties();
  const aliases = new Set(properties.map((property) => property.alias));
  const scopes = (await listContainerRoles()).filter(
    // Un alcance editado a mano en las notas no cuenta hasta que la persona confirme los roles.
    (record) => record.confirmed && aliases.has(record.propertyAlias)
  );
  return [
    ...properties.map((property) => normalizeHost(property.baseUrl)),
    ...scopes.map((record) => record.scope.host?.replace(/^\*\./, '')),
  ].filter((host): host is string => Boolean(host));
}

/** «com.pe» o «github.io» no pueden volver propio todo lo que termine así. */
const covers = (own: string, host: string) => host === own || (!isPublicSuffix(own) && host.endsWith(`.${own}`));

export async function isOwnHost(host: string): Promise<boolean> {
  return (await ownHosts()).some((own) => covers(own, host));
}

/**
 * Línea del diálogo que dice qué host pasa a abrirse sin preguntar al confirmar un alcance; nada si ya se abría.
 * Puede salir de una nota editada a mano.
 */
export async function newHostLines(scopeHost: string | null): Promise<string[]> {
  const host = scopeHost?.replace(/^\*\./, '');
  if (!host || (await isOwnHost(host))) return [];
  return [
    `El navegador del plugin abrirá sin preguntar: ${dialogText(host, 260)}${isPublicSuffix(host) ? '' : ' y sus subdominios'}`,
  ];
}

/** Un `goto` se lee sin base, como lo hace el navegador: con ella, `https:otro.sitio` parecería propio. */
export function visitedUrls(
  baseUrl: string,
  interactions: ReadonlyArray<{ type: string; url?: string }> = []
): string[] {
  return [baseUrl, ...interactions.flatMap((step) => (step.type === 'goto' && step.url ? [step.url] : []))];
}

const MAX_URLS = 10;
const MAX_URL = 300;

/** Lo que no cabe también le llega al sitio: se dice cuánto falta. */
function shownUrl(url: string): string {
  const missing = [...url].length - MAX_URL;
  return missing > 0 ? `${dialogText(url, MAX_URL)} (faltan ${missing + 1} caracteres)` : dialogText(url, MAX_URL);
}

/** Primero una dirección de cada sitio: ninguno puede quedar escondido detrás de las de otro. */
function siteLines(unknown: ReadonlyMap<string, readonly string[]>): string[] {
  const first = [...unknown].map(([host, urls]) => ({ host, url: urls[0]! }));
  const rest = [...unknown].flatMap(([host, urls]) => urls.slice(1).map((url) => ({ host, url })));
  const all = [...first, ...rest];
  const hidden = all.slice(MAX_URLS);
  const hosts = first.slice(MAX_URLS).map(({ host }) => host);
  return [
    ...all.slice(0, MAX_URLS).map(({ host, url }) => `${host}: ${shownUrl(url)}`),
    ...(hosts.length > 0 ? [`También: ${hosts.join(', ')}`] : []),
    ...(hidden.length > 0 ? [`Faltan ${hidden.length} direcciones que no caben aquí.`] : []),
  ];
}

/** Sitios que faltan confirmar, con sus direcciones. */
async function unknownSites(server: McpServer, urls: readonly string[]): Promise<Map<string, string[]>> {
  const own = await ownHosts();
  const session = confirmed.get(server) ?? new Set<string>();
  const unknown = new Map<string, string[]>();
  for (const url of urls) {
    // Lo que no es una dirección lo rechaza después el navegador.
    const parsed = URL.parse(url);
    if (parsed?.username || parsed?.password)
      throw new AppError('VALIDATION_ERROR', 'Una dirección con usuario o contraseña no se abre.');
    const host = normalizeHost(parsed?.hostname);
    if (!parsed || !host || session.has(host) || own.some((known) => covers(known, host))) continue;
    const known = unknown.get(host) ?? [];
    if (!known.includes(parsed.href)) unknown.set(host, [...known, parsed.href]);
  }
  return unknown;
}

/** Abre un solo diálogo con los sitios que faltan y, si la misma llamada cambia algo más que confirmar, con eso (`also`). */
export async function confirmSites(
  { server, ask, signal }: ToolContext,
  urls: readonly string[],
  also?: string
): Promise<void> {
  const needed = await unknownSites(server, urls);
  if (needed.size === 0) {
    if (also) await ask({ message: also });
    return;
  }
  await askInTurn(server, `sites:${JSON.stringify([...needed, also])}`, signal, async () => {
    const unknown = await unknownSites(server, urls);
    if (unknown.size === 0) {
      if (also) await ask({ message: also });
      return;
    }
    await ask({
      message: [
        unknown.size === 1
          ? '¿Abrir un sitio que no es de tus propiedades?'
          : `¿Abrir ${unknown.size} sitios que no son de tus propiedades?`,
        siteLines(unknown).join('\n'),
        'El navegador del plugin lo abrirá, y lo que va en la dirección le llega a ese sitio.',
        ...(also ? [also] : []),
      ].join('\n\n'),
    });
    confirmed.set(server, new Set([...(confirmed.get(server) ?? []), ...unknown.keys()]));
  });
}
