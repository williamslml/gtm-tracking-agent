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

/** Sin punto no hay subdominios: «com» no puede volver propio todo lo que termine así. */
const covers = (own: string, host: string) => host === own || (own.includes('.') && host.endsWith(`.${own}`));

export async function isOwnHost(host: string): Promise<boolean> {
  return (await ownHosts()).some((own) => covers(own, host));
}

/** Un `goto` se lee sin base, como lo hace el navegador: con ella, `https:otro.sitio` parecería propio. */
export function visitedUrls(
  baseUrl: string,
  interactions: ReadonlyArray<{ type: string; url?: string }> = []
): string[] {
  return [baseUrl, ...interactions.flatMap((step) => (step.type === 'goto' && step.url ? [step.url] : []))];
}

export async function confirmSites({ server, ask }: ToolContext, urls: readonly string[]): Promise<void> {
  const own = await ownHosts();
  const session = confirmed.get(server) ?? new Set<string>();
  const unknown = new Map<string, string>();
  for (const url of urls) {
    // Lo que no es una dirección lo rechaza después el navegador.
    const parsed = URL.parse(url);
    if (parsed?.username || parsed?.password)
      throw new AppError('VALIDATION_ERROR', 'Una dirección con usuario o contraseña no se abre.');
    const host = normalizeHost(parsed?.hostname);
    if (!parsed || !host || session.has(host) || own.some((known) => covers(known, host))) continue;
    if (!unknown.has(host)) unknown.set(host, parsed.href);
  }
  if (unknown.size === 0) return;
  const isOne = unknown.size === 1;
  await ask({
    message: [
      isOne
        ? '¿Abrir un sitio que no es de tus propiedades?'
        : `¿Abrir ${unknown.size} sitios que no son de tus propiedades?`,
      [...unknown].map(([host, url]) => `${host}: ${dialogText(url, 300)}`).join('\n'),
      'El navegador del plugin lo abrirá, y lo que va en la dirección le llega a ese sitio.',
    ].join('\n\n'),
    confirm: isOne ? 'Conozco la dirección y quiero abrirla' : 'Conozco las direcciones y quiero abrirlas',
  });
  for (const host of unknown.keys()) session.add(host);
  confirmed.set(server, session);
}
