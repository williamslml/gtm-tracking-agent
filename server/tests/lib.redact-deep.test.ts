/** Lo que un sitio deja ver en el QA, y lo que se registra o se comparte, sale sin credenciales. */
import { describe, expect, it } from 'vitest';
import pino from 'pino';
import { AppError } from '../src/lib/errors.js';
import { logger } from '../src/lib/logger.js';
import { cleanForReport, isSecretName, redactDeep, redactSecrets } from '../src/lib/redact.js';

it('oculta credenciales en cualquier nivel, también en un JSON guardado como texto', () => {
  const shown = redactDeep({
    count: 2,
    empty: null,
    access_token: 'abc123',
    event: { apiKey: 'k-1', monto: 10 },
    postData: JSON.stringify({ user: { password: 'clave-1' }, items: [{ id: 1 }] }),
    headers: { 'x-api-key': 'k-2', authorization: 'Basic dXN1YXJpbzpjbGF2ZQ==' },
    field: { name: 'password', value: 'clave-2' },
    form: 'user=ana&passwd=clave-3&gtm_auth%3Dcodigo-4',
  }) as Record<string, unknown>;
  expect(JSON.stringify(shown)).not.toMatch(/abc123|k-[12]|clave-|dXN1|codigo-4/);
  expect(shown).toMatchObject({ count: 2, empty: null, event: { monto: 10 } });
  expect(JSON.parse(shown.postData as string)).toMatchObject({ items: [{ id: 1 }] });
});

const SECRETS = [
  ...['sessionid', 'session_id', 'JSESSIONID', 'PHPSESSID', 'sid', 'signature', 'sig', 'X-Amz-Signature', 'csrf'],
  ...['X-Amz-Credential', 'X-Amz-Security-Token', 'x-goog-signature', 'AWSAccessKeyId', 'csrf_token', 'client-secret'],
  ...['private_key', 'privateKey', 'credential', 'jwt', 'otp', 'cvv', 'contraseña', 'contrasena', 'clave', 'auth'],
  ...['cookie', 'Set-Cookie', 'refreshToken', 'authorizationCode'],
];
const PLAIN = [
  ...['key', 'code', 'status', 'section', 'design', 'side', 'author', 'passed', 'event_name', 'ga_session_id'],
  ...['signature_type', 'tokenizer', 'keyword', 'sigla', 'authenticated'],
];

describe('nombres', () => {
  it.each(SECRETS)('%s es una credencial', (name) => {
    expect(isSecretName(name)).toBe(true);
    expect(redactDeep({ [name]: 'valor-1' })).toEqual({ [name]: '[oculto]' });
    expect(redactDeep({ key: name, value: 'valor-1' })).toEqual({ key: name, value: '[oculto]' });
    expect(redactSecrets(`https://x.test/?a=1&${name}=valor-1&b=2`)).toBe(`https://x.test/?a=1&${name}=[oculto]&b=2`);
    expect(redactSecrets(`{"${name}": "valor-1", "b": 2}`)).toBe(`{"${name}": "[oculto]", "b": 2}`);
  });

  it.each(PLAIN)('%s no lo es', (name) => {
    expect(isSecretName(name)).toBe(false);
    expect(redactSecrets(`?${name}=valor-1`)).toBe(`?${name}=valor-1`);
  });
});

describe('textos', () => {
  it.each([
    ['Authorization: Digest abcdef123456', 'Authorization: Digest [oculto]'],
    ['Authorization: abcdef123456', 'Authorization: [oculto]'],
    ['authorization: Bearer abcdef123456', 'authorization: Bearer [oculto]'],
    ['Cookie: a=uno; b=dos\nHost: x', 'Cookie: [oculto]\nHost: x'],
    ['api_key=clave-1 Bearer abcdef123456', 'api_key=[oculto] Bearer [oculto]'],
    ['sid=clave-1 [oculto]', 'sid=[oculto] [oculto]'],
    [String.raw`"{\"token\":\"abc def\",\"b\":1}"`, String.raw`"{\"token\":\"[oculto]\",\"b\":1}"`],
    ['password="una frase, con todo" fin', 'password="[oculto]" fin'],
    ['?token=ab%2Fcd,ef}gh&b=1', '?token=[oculto]&b=1'],
    ['u=https%3A%2F%2Fx.test%3Fsid%3Dabc%26b%3D1', 'u=https%3A%2F%2Fx.test%3Fsid%3D[oculto]%26b%3D1'],
    ['%7B%22token%22%3A%22abc%22%2C%22b%22%3A1%7D', '%7B%22token%22%3A%22[oculto]%22%2C%22b%22%3A1%7D'],
    [`llave AKIA${'A1'.repeat(8)}`, 'llave [oculto]'],
    [`llave AIza${'a1'.repeat(18)}`, 'llave [oculto]'],
    [`llave 1//0${'a1'.repeat(18)}`, 'llave [oculto]'],
    [`llave 1%2F%2F0${'a1'.repeat(18)}`, 'llave [oculto]'],
    [`llave 1%252F%252F0${'a1'.repeat(18)}`, 'llave [oculto]'],
    [`callback?code=4/0A${'b1'.repeat(18)}&scope=x`, 'callback?code=[oculto]&scope=x'],
    [`code%3D4%2F0A${'b1'.repeat(18)}`, 'code%3D[oculto]'],
    [`cliente GOCSPX-${'a1'.repeat(14)}`, 'cliente [oculto]'],
    [`x%3Dya29.${'a1'.repeat(9)}`, 'x%3D[oculto]'],
    ['envía Basic dXN1YXJpbzpjbGF2ZQ== al sitio', 'envía Basic [oculto] al sitio'],
    ['el token es abcDEF123456ghiJKL789.', 'el token es [oculto]'],
    ['Invalid access token abcDEF123456ghiJKL789 for user', 'Invalid access token [oculto] for user'],
    ['La contraseña es «abcDEF123456ghiJKL789»', 'La contraseña es «[oculto]»'],
    ['Bearer%20abcdef123456&b=1', 'Bearer [oculto]&b=1'],
    ['-----BEGIN PRIVATE KEY-----\nMIIEabc\n-----END PRIVATE KEY----- fin', '[oculto] fin'],
    ['https://ana:clave-1@x.test/a', 'https://ana:[oculto]@x.test/a'],
    ['user[password]=clave-1&b=1', 'user[password]=[oculto]&b=1'],
    ['user%5Bpassword%5D=clave-1&b=1', 'user%5Bpassword%5D=[oculto]&b=1'],
    ["Map { 'token' => 'abc' }", "Map { 'token' => '[oculto]' }"],
  ])('%s', (text, expected) => {
    expect(redactSecrets(text)).toBe(expected);
    expect(redactSecrets(expected)).toBe(expected);
  });

  it.each([
    'Cookies: rechazadas por la persona',
    'La clave: probar antes de publicar',
    'if (token === null) return;',
    'access_token={{DLV - token}}&b=1',
    'https://x.test/ruta?utm_source=correo&gclid=abc',
    'tokens.map((token) => token.id)',
    ...['pk_evento_2024', 'sk_checkout_step_1_done2', 'npm_install_click1', 'rk-rack-3000-negro', 'sk_test_paso_2'],
    'https://x.test:8080/npm/@marca/a@1.2.3/a.js',
    'plan=basic+mensualidad',
    'La clave es purchase_complete_2024 y el token es obligatorio',
    'Este token GTM-ABC1234 no existe',
    'token de 1234567890123456 caracteres',
    'Compra de Basic Membership y basic subscription',
    'lista[0]=uno&items%5B0%5D=dos',
  ])('no toca «%s»', (text) => expect(redactSecrets(text)).toBe(text));

  it('el tiempo no se dispara con un texto largo', () => {
    const started = Date.now();
    for (const piece of [
      'a',
      'token',
      'token=',
      'token ',
      'token a1',
      '%26',
      '"token":"',
      'a.b-c_',
      '\\"',
      '{{',
      'x: ',
      '://a:',
      '://',
      '-----BEGIN PRIVATE KEY-----',
      '%5B',
      '1%2F',
    ])
      redactSecrets(piece.repeat(200_000 / piece.length));
    redactSecrets(`token${' '.repeat(200_000)}x`);
    expect(Date.now() - started).toBeLessThan(5_000);
  });
});

it.each([
  `sk_live_${'aB3d'.repeat(6)}`,
  `pk_test_${'ab3d'.repeat(6)}`,
  'sk_test_abc12345',
  `rk_live_${'aB3d'.repeat(24)}`,
  `sk-proj-${'aB3_d-'.repeat(12)}`,
  `sk-ant-api03-${'aB3_d-'.repeat(15)}AA`,
  `sk-${'aB3d'.repeat(12)}`,
  `sk-or-v1-${'0a1b'.repeat(16)}`,
  'sk-lf-12345678-90ab-cdef-1234-567890abcdef',
  'sk_aB3-dE4_fG5-hI6j',
  `npm_${'aB3d'.repeat(9)}`,
  `ghp_${'aB3d'.repeat(9)}`,
  `github_pat_${'aB3d'.repeat(5)}_${'aB3d'.repeat(12)}`,
  `glpat-${'aB3_-'.repeat(4)}`,
  `shpat_${'0a1b'.repeat(8)}`,
  `whsec_${'aB3d'.repeat(8)}`,
  'xoxb-1234567890-abcdefghij',
])('oculta la clave %s entera', (key) => {
  expect(redactSecrets(`usa ${key} aquí`)).toBe('usa [oculto] aquí');
});

it('un valor del propio plugin se puede dejar pasar', () => {
  const shown = redactDeep({ sessionId: 'propia', site: { sessionId: 'ajena' } }, '', (value) => value === 'propia');
  expect(shown).toEqual({ sessionId: 'propia', site: { sessionId: '[oculto]' } });
});

it('un informe tampoco lleva correos, aunque vayan codificados', () => {
  expect(cleanForReport('ana@x.com y ana%40x.com, token=abc')).toBe('[correo] y [correo], token=[oculto]');
});

it('el registro de un error no lleva credenciales, tampoco en la pila ni en la causa', () => {
  const { err } = (logger as unknown as Record<symbol, { err: (error: unknown) => unknown }>)[
    pino.symbols.serializersSym
  ]!;
  const error = new AppError('GTM_API_ERROR', 'token=clave-1', { cause: 'refresh_token: clave-2' });
  expect(error.stack).toContain('clave-1');
  for (const item of [error, new Error('token=clave-1'), 'token=clave-1'])
    expect(JSON.stringify(err(item))).not.toMatch(/clave-/);
});
