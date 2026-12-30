/**
 * Qué parece un dato personal: por el nombre del campo y, en lo escrito como valor fijo, también por la
 * forma del valor. Un id, una ruta, un precio o una variable `{{...}}` no lo son.
 */
import type { tagmanager_v2 } from 'googleapis';
import { rowName } from './parameter-mapper.js';
import { readSdkEvents } from './tagging-style.js';

/** Nombres de campo que suelen llevar datos personales. */
export const PERSONAL = /^(e?mail|correo|user_?email|phone|tel(efono|éfono)?|celular|m[oó]vil|dni|rut|cpf|curp|cedula|documento|passport|pasaporte|(first|last|full)_?name|nombres?|apellidos?|address|direcci[oó]n|birth(_?date|day)?|fecha_nacimiento)$/i;

const EMAIL = /[\w.+-]+@[\w-]+(\.[\w-]+)*\.[a-z]{2,}/gi;
const FILE = /\.(png|jpe?g|gif|svg|webp|avif)$/i;
/** Un hash SHA-256 ya no identifica a simple vista. */
const HASH = /^[a-f0-9]{64}$/i;
const digits = (value: string) => value.replace(/\D/g, '').length;

/** El campo solo no basta: `documento: 'DNI'` o `direccion: 'arriba'` no dicen nada de una persona. */
const BY_NAME: Array<[RegExp, (value: string) => boolean]> = [
  [/^(phone(_?number)?|ph|tel(efono|éfono)?|celular|m[oó]vil|dni|rut|cpf|curp|cedula|documento|passport|pasaporte)$/i, (value) => digits(value) >= 6],
  [/^((first|last|full)_?name|apellidos?|nombre_?completo)$/i, (value) => /\p{L}/u.test(value)],
  [/^(address|direcci[oó]n)$/i, (value) => /\p{L}/u.test(value) && digits(value) > 0],
  [/^(birth(_?date|day)?|fecha_nacimiento)$/i, (value) => digits(value) >= 4],
];

function isPersonal(field: string, raw: string): boolean {
  const value = raw.replace(/\{\{[^{}]*\}\}/g, '').trim();
  if (!value || HASH.test(value)) return false;
  if ((value.match(EMAIL) ?? []).some((email) => !FILE.test(email))) return true;
  const name = field.replace(/^(user|customer|client|cliente)[_-]/i, '');
  return BY_NAME.some(([pattern, looksLike]) => pattern.test(name) && looksLike(value));
}

type Pair = [field: string, value: string];

/** Lo fijo de un evento del SDK: cada `{ key, source: 'fixed', value }`, esté donde esté. */
function sdkPairs(node: unknown): Pair[] {
  if (Array.isArray(node)) return node.flatMap(sdkPairs);
  if (typeof node !== 'object' || node === null) return [];
  const { key, source, value } = node as Record<string, unknown>;
  const own: Pair[] = source === 'fixed' && (typeof value === 'string' || typeof value === 'number') ? [[String(key ?? ''), String(value)]] : [];
  return [...own, ...Object.values(node).flatMap(sdkPairs)];
}

/** Lo escrito en los parámetros de un tag, con las filas nombre/valor de sus tablas. El código va aparte. */
function parameterPairs(parameters: tagmanager_v2.Schema$Parameter[]): Pair[] {
  return parameters.flatMap((item): Pair[] => {
    const row = item.map ? rowName(item) : undefined;
    if (row) return [[row, item.map!.find((entry) => entry.key === 'value' || entry.key === 'parameterValue')?.value ?? '']];
    if (item.key === 'html') return [];
    return [[item.key ?? '', item.value ?? ''], ...parameterPairs([...(item.list ?? []), ...(item.map ?? [])])];
  });
}

/** Los campos de un tag que tienen un dato personal escrito como valor fijo. Nunca devuelve el valor. */
export function fixedPersonalData(tag: tagmanager_v2.Schema$Tag): string[] {
  const pairs = [...parameterPairs(tag.parameter ?? []), ...readSdkEvents(tag).flatMap((event) => sdkPairs(event.config))];
  return [...new Set(pairs.filter(([field, value]) => isPersonal(field, value)).map(([field]) => field))];
}
