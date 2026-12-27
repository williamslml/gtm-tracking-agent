/**
 * Compara dos entidades de GTM por su configuración. La misma entidad leída
 * desde el workspace y desde la versión publicada trae rutas y huellas
 * distintas aunque no haya cambiado nada.
 */
const LOCATION_KEYS = ['path', 'workspaceId', 'tagManagerUrl', 'fingerprint'];

function canonical(value: unknown, ignored: ReadonlySet<string>): string {
  if (Array.isArray(value)) return `[${value.map((item) => canonical(item, ignored)).join(',')}]`;
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'undefined';
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record)
    // `paused: false` y la ausencia de `paused` significan lo mismo en GTM.
    .filter((key) => !ignored.has(key) && record[key] !== undefined && !(key === 'paused' && record[key] === false))
    .sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${canonical(record[key], ignored)}`).join(',')}}`;
}

export function sameConfiguration(a: unknown, b: unknown, alsoIgnore: readonly string[] = []): boolean {
  const ignored = new Set([...LOCATION_KEYS, ...alsoIgnore]);
  return canonical(a, ignored) === canonical(b, ignored);
}
