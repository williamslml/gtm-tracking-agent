/**
 * Qué direcciones abre el navegador sin preguntar: las de las propiedades
 * registradas que la persona registró o confirmó en este equipo. Las demás las
 * confirma ella, porque lo que va en una dirección le llega a ese sitio y la
 * elige el modelo, que lee texto ajeno. Las notas pueden ser compartidas: un
 * sitio que agregó otra persona se confirma una vez aquí.
 */
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { listContainerRoles, normalizeHost } from '../gtm/container-roles.js';
import { getProperty, listProperties } from '../gtm/property-registry.js';
import { dialogText } from '../lib/dialog.js';
import { AppError } from '../lib/errors.js';
import { readState, updateState } from '../store/state.js';
import type { ToolContext } from './tool.js';

const confirmed = new WeakMap<McpServer, Set<string>>();

/** Los sitios de las notas, sean o no de confianza en este equipo. */
async function noteHosts(options: { includeDisconnected?: boolean } = {}): Promise<string[]> {
  const properties = await listProperties(options);
  const aliases = new Set(properties.map((property) => property.alias));
  const scopes = (await listContainerRoles()).filter((record) => aliases.has(record.propertyAlias));
  return [...properties.map((property) => normalizeHost(property.baseUrl)), ...scopes.map((record) => record.scope.host?.replace(/^\*\./, ''))].filter(
    (host): host is string => Boolean(host)
  );
}

/** Sin punto no hay subdominios: «com» no puede volver propio todo lo que termine así. */
const covers = (own: string, host: string) => host === own || (own.includes('.') && host.endsWith(`.${own}`));

export const isCovered = (hosts: readonly string[], host: string) => hosts.some((own) => covers(own, host));

/**
 * Los confirmados en este equipo. La primera vez que corre una versión que lo anota,
 * se dan por confirmados los que ya estaban: quien usa el plugin no vuelve a responder.
 * Se llama antes de registrar o de cambiar de carpeta, para no anotar de más.
 */
export async function trustedHosts(): Promise<string[]> {
  const saved = readState().trustedHosts;
  if (saved) return saved;
  const known = await noteHosts({ includeDisconnected: true });
  return updateState((state) => (state.trustedHosts ??= [...new Set(known)]));
}

export async function trustHosts(urlsOrHosts: ReadonlyArray<string | null | undefined>): Promise<void> {
  await trustedHosts();
  const added = urlsOrHosts.map((value) => normalizeHost(value?.replace('*.', ''))).filter((host): host is string => Boolean(host));
  updateState((state) => void (state.trustedHosts = [...new Set([...(state.trustedHosts ?? []), ...added])]));
}

export async function isOwnHost(host: string): Promise<boolean> {
  return isCovered(await noteHosts(), host) && isCovered(await trustedHosts(), host);
}

/** Un `goto` se lee sin base, como lo hace el navegador: con ella, `https:otro.sitio` parecería propio. */
export function visitedUrls(baseUrl: string, interactions: ReadonlyArray<{ type: string; url?: string }> = []): string[] {
  return [baseUrl, ...interactions.flatMap((step) => (step.type === 'goto' && step.url ? [step.url] : []))];
}

export async function confirmSites({ server, ask }: ToolContext, urls: readonly string[]): Promise<void> {
  const [inNotes, trusted] = [await noteHosts(), await trustedHosts()];
  const session = confirmed.get(server) ?? new Set<string>();
  const unknown = new Map<string, string>();
  for (const url of urls) {
    // Lo que no es una dirección lo rechaza después el navegador.
    const parsed = URL.parse(url);
    if (parsed?.username || parsed?.password) throw new AppError('VALIDATION_ERROR', 'Una dirección con usuario o contraseña no se abre.');
    const host = normalizeHost(parsed?.hostname);
    if (!parsed || !host || session.has(host) || (isCovered(inNotes, host) && isCovered(trusted, host))) continue;
    if (!unknown.has(host)) unknown.set(host, parsed.href);
  }
  if (unknown.size === 0) return;
  const isOne = unknown.size === 1;
  const shared = [...unknown.keys()].filter((host) => isCovered(inNotes, host));
  const areShared = shared.length === unknown.size;
  const title = areShared
    ? isOne
      ? '¿Abrir un sitio de las notas que no habías confirmado en este equipo?'
      : `¿Abrir ${unknown.size} sitios de las notas que no habías confirmado en este equipo?`
    : isOne
      ? '¿Abrir un sitio que no es de tus propiedades?'
      : `¿Abrir ${unknown.size} sitios que no son de tus propiedades?`;
  await ask({
    message: [
      title,
      [...unknown].map(([host, url]) => `${host}: ${dialogText(url, 300)}`).join('\n'),
      areShared
        ? 'Alguien más pudo agregarlo a las notas compartidas. El navegador del plugin lo abrirá, y lo que va en la dirección le llega a ese sitio.'
        : 'El navegador del plugin lo abrirá, y lo que va en la dirección le llega a ese sitio.',
    ].join('\n\n'),
    confirm: isOne ? 'Conozco la dirección y quiero abrirla' : 'Conozco las direcciones y quiero abrirlas',
  });
  for (const host of unknown.keys()) session.add(host);
  confirmed.set(server, session);
  if (shared.length > 0) await trustHosts(shared);
}

/** Antes de cambiar de carpeta: la nueva puede ser de un equipo y sus sitios no cuentan como ya usados. */
export async function keepTrustedHosts(): Promise<void> {
  try {
    await trustedHosts();
  } catch (error) {
    if (!(error instanceof AppError)) throw error;
    // La carpeta de hoy no se puede leer: no se da nada por confirmado.
    updateState((state) => void (state.trustedHosts ??= []));
  }
}

/** Para las herramientas que reciben la propiedad y abren su dirección, que sale de las notas. */
export async function confirmPropertySite(context: ToolContext, propertyAlias: string): Promise<void> {
  const { baseUrl } = await getProperty(propertyAlias);
  if (baseUrl) await confirmSites(context, [baseUrl]);
}
