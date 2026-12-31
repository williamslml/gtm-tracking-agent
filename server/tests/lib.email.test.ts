/** Un correo se reconoce como sea que esté escrito, sin tomar por correo un archivo ni una versión. */
import { describe, expect, it } from 'vitest';
import { findEmails, hasEmail, hideEmails } from '../src/lib/email.js';

const base64 = (text: string) => Buffer.from(text).toString('base64');

describe('hideEmails', () => {
  it.each([
    ['normal', 'escribe a ana.perez+web@correo.com.pe.', 'escribe a [correo].'],
    ['con tildes', 'josé@example.com', '[correo]'],
    ['con tildes separadas de su letra', 'jose\u0301@example.com', '[correo]'],
    ['dominio con ñ', 'ana@ñandú.com', '[correo]'],
    ['dominio en punycode', 'ana@example.xn--p1ai', '[correo]'],
    ['codificado en una ruta', '/u/ana%40example.com/perfil', '/u/[correo]/perfil'],
    ['codificado en una consulta', '?m=ana%40example.com&x=1', '?m=[correo]&x=1'],
    ['con + y tilde codificados', 'q=jos%C3%A9%2Bweb%40example%2Ecom;', 'q=[correo];'],
    ['codificado dos veces', 'ana%2540example.com', '[correo]'],
    ['codificado cuatro veces', 'ana%2525252540example.com', '[correo]'],
    ['después de un espacio codificado', 'hola%20ana%40example.com', 'hola%20[correo]'],
    ['entidad decimal', 'ana&#64;example.com', '[correo]'],
    ['entidad hexadecimal', 'ana&#x0040;example&#46;com', '[correo]'],
    ['entidad con nombre', 'ana&commat;example&period;com', '[correo]'],
    ['escape de JavaScript', "'ana\\u0040example.com', 'ana\\x40example.com'", "'[correo]', '[correo]'"],
    ['invisible antes de la arroba', 'ana\u200b@example.com', '[correo]'],
    ['invisible en el dominio', 'ana@exam\u00adple.com', '[correo]'],
    ['ancho completo', 'ana＠example．com', '[correo]'],
    ['con espacios', 'correo: ana @ example.com', 'correo: [correo]'],
    ['base64', `id=${base64('ana@example.com')}`, 'id=[correo]'],
    ['base64 en una ruta', `/perfil-usuario/${base64('ana@example.com')}/x`, '/perfil-usuario/[correo]/x'],
    ['base64 de un JSON', base64('{"email":"ana@example.com"}'), '[correo]'],
    ['varios', 'a@example.com,b@example.com', '[correo],[correo]'],
    ['dos arrobas', 'a@b@example.com', 'a@[correo]'],
    ['texto pegado al dominio', 'ana@example.com-fin', '[correo]-fin'],
    ['junto a un emoji', '😀 ana@example.com 😀', '😀 [correo] 😀'],
  ])('%s', (_name, text, expected) => {
    expect(hideEmails(text)).toBe(expected);
    expect(hasEmail(text)).toBe(true);
  });

  it.each([
    '/img/logo@2x.png',
    'https://cdn.jsdelivr.net/npm/paquete@1.2.3/dist/x.min.js',
    'https://cdn.jsdelivr.net/npm/%40scope/paquete@1.0.0-beta.2/x.js',
    'https://cdn.jsdelivr.net/gh/dueno/repo@0123456789abcdef0123456789abcdef01234567/sdk/x.js',
    'sigue a @marca.com',
    'ana@localhost',
    '@',
    '100% de avance',
    '%E0%A4%A',
    '&#99999999; &#1114112;',
    'sha384-oqVuAfXRKap7fdgcCY5uykM6+R9GqQ8K/uxy9rx7HNQlGYl1kPzQho1wx4JwY8wC',
    'clase_muy_larga_de_un_boton_principal',
    Buffer.from([0xff, 0x40, 0x00, 0x61, 0x40, 0x62, 0x2e, 0x63, 0x6f, 0x6d]).toString('base64'),
    '',
  ])('deja igual: %s', (text) => {
    expect(hideEmails(text)).toBe(text);
    expect(hasEmail(text)).toBe(false);
  });

  it('usa el reemplazo tal cual', () => {
    expect(hideEmails('ana@example.com', '$&')).toBe('$&');
  });

  it('no cambia al repetirse', () => {
    const once = hideEmails('a ana%40example.com');
    expect(hideEmails(once)).toBe(once);
  });
});

it('findEmails da las posiciones en el texto original', () => {
  const text = 'á 😀 ana%2540example.com fin';
  expect(findEmails(text).map(({ start, end }) => text.slice(start, end))).toEqual(['ana%2540example.com']);
});

it.each(['a', 'a.', 'a@', '@a.', 'a-', '%25', '%', '&#', 'a@a.', '/a', ' @ ', 'YW5h'])(
  'con «%s» repetido no se vuelve lento',
  (piece) => {
    const text = piece.repeat(Math.ceil(200_000 / piece.length));
    const before = performance.now();
    findEmails(text);
    // Con costo cuadrático tardaría más de un minuto; el margen es para un equipo ocupado.
    expect(performance.now() - before).toBeLessThan(5_000);
  }
);
