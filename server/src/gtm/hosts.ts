/** A qué propiedad pertenece un host de GA4, y si es de producción. */
import { isUrlInScope, normalizeHost, type ContainerScope } from './container-roles.js';

export type HostKind = 'production' | 'local' | 'test' | 'proxy' | 'junk';

const TEST_WORD =
  /^(staging|stage|stg|dev|develop|test|testing|qa|uat|sandbox|preview|preprod|demo|prueba|pruebas)\d*$/;
const TEST_TLD = /\.(test|invalid|example|localhost)$/;
const TUNNEL = /(\.|^)(ngrok(-free)?\.(io|app|dev)|trycloudflare\.com)$/;
const PROXY =
  /(\.|^)(translate\.goog|translate\.googleusercontent\.com|googleweblight\.com|webcache\.googleusercontent\.com|translate\.yandex\.(net|ru|com)|microsofttranslator\.com)$/;

const hasTestWord = (label: string) => label.split('-').some((part) => TEST_WORD.test(part));

/** Segundos niveles que un país usa como sufijo: `tienda.com.pe`. En `staging.bcp.pe`, `bcp` es el dominio. */
const SECOND_LEVEL =
  /^(com?|org?|net?|gob|gov|gub|go|gouv|govt|edu?|ac|mil|nom|info|biz|ltd|plc|sch|firm|ind|gen|art|web)$/;

/** El dominio registrable (las dos últimas etiquetas, o tres con `.com.pe`) no cuenta como etiqueta de entorno. */
const registrableSize = (labels: readonly string[]) =>
  labels.length > 2 && labels.at(-1)!.length === 2 && SECOND_LEVEL.test(labels.at(-2)!) ? 3 : 2;

export function classifyHost(value: string): HostKind {
  const host = value.trim().toLowerCase().replace(/\.$/, '');
  if (
    host === 'localhost' ||
    /^\d{1,3}(\.\d{1,3}){3}$/.test(host) ||
    /^\[?[0-9a-f]*:[0-9a-f:.]+\]?$/.test(host) ||
    host.endsWith('.local')
  )
    return 'local';
  if (!/^[a-z0-9.-]+$/.test(host) || !host.includes('.')) return 'junk';
  if (PROXY.test(host)) return 'proxy';
  if (TEST_TLD.test(host) || TUNNEL.test(host)) return 'test';
  const labels = host.split('.');
  return labels.slice(0, -registrableSize(labels)).some(hasTestWord) ? 'test' : 'production';
}

/** `staging.tienda.com` → `tienda.com`: la dirección de pruebas de una propiedad dice de qué sitio es. */
export function productionHostOf(host: string): string {
  const labels = host.split('.');
  const size = registrableSize(labels);
  const kept = labels.filter((label, index) => index >= labels.length - size || !hasTestWord(label));
  return kept.length >= 2 ? kept.join('.') : host;
}

export interface ScopedProperty {
  alias: string;
  scope: ContainerScope;
}

const rank = ({ type, host }: ContainerScope) =>
  [type === 'routes' ? 3 : type === 'subdomain' ? (host?.startsWith('*.') ? 1 : 2) : 0, host?.length ?? 0] as const;

/** Las propiedades a las que pertenece esa página: gana el alcance más específico y un empate se queda todas. */
export function assignHost(properties: readonly ScopedProperty[], host: string, path: string): string[] {
  const clean = normalizeHost(host);
  if (!clean) return [];
  const url = `https://${clean}${path.startsWith('/') ? path : '/'}`;
  const matching = properties.filter((property) => property.scope.host && isUrlInScope(property.scope, url));
  const best = matching.map((property) => rank(property.scope)).sort((a, b) => b[0] - a[0] || b[1] - a[1])[0];
  return best
    ? matching.filter((property) => rank(property.scope).join() === best.join()).map((property) => property.alias)
    : [];
}
