/**
 * Qué parece un dato personal: por el nombre del campo y, en lo escrito como valor fijo, también por la
 * forma del valor. Un id, una ruta, un precio o una variable `{{...}}` no lo son.
 */
import type { tagmanager_v2 } from 'googleapis';
import { hasEmail } from '../lib/email.js';
import { rowName } from './parameter-mapper.js';
import { readSdkEvents } from './tagging-style.js';

interface Kind {
  /** Palabras del nombre, o dos seguidas pegadas: `customer_phone_number`, `firstName`. */
  words: RegExp;
  /** Solo cuando la palabra es todo el nombre: en `nombre_producto` o `app_movil` dicen otra cosa. */
  whole?: RegExp;
  /** Con un valor fijo, además del nombre hace falta esta forma. Sin ella, el nombre no basta. */
  looksLike?: (value: string) => boolean;
}

/** Un hash SHA-256 ya no identifica a simple vista. */
const HASH = /^[a-f0-9]{64}$/i;
const digits = (value: string) => value.replace(/\D/g, '').length;
/** Una ruta o una dirección web no es un teléfono, un documento ni un domicilio. */
const isLocation = (value: string) => /^(\/|https?:\/\/)/i.test(value);

/** La única lista de campos personales. El campo solo no basta: `documento: 'DNI'` no dice nada de una persona. */
const KINDS: Kind[] = [
  { words: /^(e?mail|e?mailaddress|correo|useremail)$/ },
  {
    words: /^(tele?phone|phone|tel|telefono|celular|cell?phone|(phone|mobile|cell|whatsapp)number)$/,
    whole: /^(ph|movil|mobile|whatsapp)$/,
    looksLike: (value) => digits(value) >= 6,
  },
  {
    words: /^(dni|rut|ruc|nif|nit|cuit|cuil|cpf|curp|ssn|cedula|documento|documentnumber|passport|pasaporte)$/,
    whole: /^nie$/,
    looksLike: (value) => digits(value) >= 6,
  },
  { words: /^(iban|cardnumber|creditcard)$/, whole: /^tarjeta$/, looksLike: (value) => digits(value) >= 12 },
  {
    words: /^(firstname|lastname|middlename|fullname|givenname|familyname|surname|apellidos?|nombrecompleto)$/,
    looksLike: (value) => /\p{L}/u.test(value),
  },
  {
    words: /^(address(line)?\d?|streetaddress|direccion|domicilio)$/,
    whole: /^(street|calle)$/,
    looksLike: (value) => /\p{L}/u.test(value) && digits(value) > 0,
  },
  {
    words: /^(zipcode|postalcode|postcode|codigopostal)$/,
    whole: /^zip$/,
    looksLike: (value) => digits(value) >= 3,
  },
  { words: /^(birth|birthday|birthdate|nacimiento)$/, whole: /^dob$/, looksLike: (value) => digits(value) >= 4 },
  { words: /^(nombrecliente|username)$/, whole: /^(nombres?|name|gender|latitude|longitude)$/ },
];

/** Con una de estas el campo describe el dato (su id, tipo o estado) o una acción (`tel_click`): no lo contiene. */
const ABOUT =
  /^(id|ids|tipo|type|status|estado|price|precio|path|ruta|route|url|count|total|enabled|opt|optin|verified|valid|category|categoria|model|modelo|format|formato|length|method|selector|domain|version|clicks?|clic|clicked|sent|enviad[oa]|copied|copiad[oa]|download(ed)?|descarga|descargad[oa]|view(ed)?|submit(ted)?|success|error|menu|button|boton|link|enlace)$/;
/** Palabras que solo dicen de quién es. */
const OWNER = /^(user|customer|client|cliente|usuario|contacto|titular|numero|number)$/;

function kindOf(name: string): Kind | undefined {
  const parts = name
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  if (parts.some((part) => ABOUT.test(part))) return undefined;
  const own = parts.filter((part) => !OWNER.test(part));
  const joined = (list: string[]) => list.slice(1).map((part, index) => `${list[index]}${part}`);
  // También sin las palabras de en medio: `nombre_cliente_completo`.
  const words = [...parts, ...joined(parts), ...joined(own)];
  return KINDS.find(
    (kind) => words.some((word) => kind.words.test(word)) || (own.length === 1 && kind.whole?.test(own[0]!))
  );
}

/** ¿El nombre del campo dice que guarda un dato de una persona? */
export const isPersonalName = (name: string): boolean => kindOf(name) !== undefined;

function isPersonal(field: string, raw: string): boolean {
  const value = raw.replace(/\{\{[^{}]*\}\}/g, '').trim();
  if (!value || HASH.test(value)) return false;
  if (hasEmail(value)) return true;
  return !isLocation(value) && Boolean(kindOf(field)?.looksLike?.(value));
}

type Pair = [field: string, value: string];

/** Lo fijo de un evento del SDK: cada `{ key, source: 'fixed', value }`, esté donde esté. */
function sdkPairs(node: unknown): Pair[] {
  if (Array.isArray(node)) return node.flatMap(sdkPairs);
  if (typeof node !== 'object' || node === null) return [];
  const { key, source, value } = node as Record<string, unknown>;
  const own: Pair[] =
    source === 'fixed' && (typeof value === 'string' || typeof value === 'number')
      ? [[String(key ?? ''), String(value)]]
      : [];
  return [...own, ...Object.values(node).flatMap(sdkPairs)];
}

/** Lo escrito en los parámetros de un tag, con las filas nombre/valor de sus tablas. El código va aparte. */
function parameterPairs(parameters: tagmanager_v2.Schema$Parameter[]): Pair[] {
  return parameters.flatMap((item): Pair[] => {
    const row = item.map ? rowName(item) : undefined;
    if (row)
      return [[row, item.map!.find((entry) => entry.key === 'value' || entry.key === 'parameterValue')?.value ?? '']];
    if (item.key === 'html') return [];
    return [[item.key ?? '', item.value ?? ''], ...parameterPairs([...(item.list ?? []), ...(item.map ?? [])])];
  });
}

/** Los campos de un tag que tienen un dato personal escrito como valor fijo. Nunca devuelve el valor. */
export function fixedPersonalData(tag: tagmanager_v2.Schema$Tag): string[] {
  const pairs = [
    ...parameterPairs(tag.parameter ?? []),
    ...readSdkEvents(tag).flatMap((event) => sdkPairs(event.config)),
  ];
  return [...new Set(pairs.filter(([field, value]) => isPersonal(field, value)).map(([field]) => field))];
}
