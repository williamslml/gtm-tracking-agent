/**
 * En qué webs está instalado un contenedor. Lo que dijo la persona manda; si no, lo que muestra el
 * propio contenedor, después GA4 y por último la dirección con que se registró. Nunca se inventa.
 */
import type { tagmanager_v2 } from 'googleapis';
import { normalizeHost } from './container-roles.js';
import { classifyHost } from './hosts.js';

export type AddressSource = 'person' | 'container' | 'ga4' | 'registered' | 'missing';

export interface InstalledOn {
  source: AddressSource;
  hosts: string[];
  /** No hay dirección, o lo deducido trae una que no es la registrada: falta preguntar. */
  ask: boolean;
}

const MAX_HOSTS = 5;
const HOSTNAME = '{{Page Hostname}}';
const PAGE_URL = '{{Page URL}}';
/** «gracias.html» no es un host. */
const PAGE_FILE = /\.(html?|php|aspx?|jsp|cgi)$/;

/** Los hosts escritos tal cual en un valor; en una expresión regular, sin sus escapes. */
function hostsIn(value: string, isUrl: boolean): string[] {
  const plain = value
    .replace(/\\(?=[./-])/g, '')
    .trim()
    .toLowerCase();
  // De una dirección solo cuenta el host: el resto es la ruta.
  const text = isUrl ? (plain.replace(/^\^?(https?\??:\/\/)?/, '').split('/')[0] ?? '') : plain;
  return (text.match(/(?:[a-z0-9-]+\.)+[a-z]{2,}/g) ?? []).filter((host) => !PAGE_FILE.test(host));
}

const unique = (hosts: string[]) =>
  [...new Set(hosts.flatMap((host) => (classifyHost(host) === 'production' ? [normalizeHost(host)!] : [])))].slice(
    0,
    MAX_HOSTS
  );

/** Los que nombran los triggers y las tablas de búsqueda por host. Las excepciones no dicen dónde está. */
export function hostsShownBy(version: tagmanager_v2.Schema$ContainerVersion): string[] {
  const blocking = new Set((version.tag ?? []).flatMap((tag) => tag.blockingTriggerId ?? []));
  const firing = new Set((version.tag ?? []).flatMap((tag) => tag.firingTriggerId ?? []));
  const conditions = (version.trigger ?? [])
    .filter((trigger) => firing.has(trigger.triggerId ?? '') || !blocking.has(trigger.triggerId ?? ''))
    .flatMap((trigger) => [
      ...(trigger.filter ?? []),
      ...(trigger.customEventFilter ?? []),
      ...(trigger.autoEventFilter ?? []),
    ]);
  const fromTriggers = conditions.flatMap((condition) => {
    const of = (key: string) => condition.parameter?.find((parameter) => parameter.key === key)?.value ?? '';
    const variable = of('arg0');
    return (variable === HOSTNAME || variable === PAGE_URL) && of('negate') !== 'true'
      ? hostsIn(of('arg1'), variable === PAGE_URL)
      : [];
  });
  const fromTables = (version.variable ?? []).flatMap((variable) => {
    if (
      !['smm', 'remm'].includes(variable.type ?? '') ||
      variable.parameter?.find((item) => item.key === 'input')?.value !== HOSTNAME
    )
      return [];
    return (variable.parameter.find((item) => item.key === 'map')?.list ?? []).flatMap((row) =>
      hostsIn(row.map?.find((entry) => entry.key === 'key')?.value ?? '', false)
    );
  });
  return unique([...fromTriggers, ...fromTables]);
}

/** `registered` es el host de la propiedad; `ga4`, los que solo pueden ser de ella. */
export function installedOn(found: {
  person: string[];
  container: string[];
  ga4: string[];
  registered: string | null;
}): InstalledOn {
  const registered = found.registered && classifyHost(found.registered) === 'production' ? found.registered : null;
  const isRegistered = (host: string) =>
    registered !== null && (host === registered || host.endsWith(`.${registered}`));
  if (found.person.length > 0) return { source: 'person', hosts: found.person, ask: false };
  for (const [source, hosts] of [
    ['container', found.container],
    ['ga4', unique(found.ga4)],
  ] as const) {
    if (hosts.length > 0) return { source, hosts, ask: !hosts.every(isRegistered) };
  }
  return registered
    ? { source: 'registered', hosts: [registered], ask: false }
    : { source: 'missing', hosts: [], ask: true };
}
