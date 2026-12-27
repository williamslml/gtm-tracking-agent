/** Lo que un sitio deja ver en el QA se limpia sin romper su forma. */
import { expect, it } from 'vitest';
import { redactDeep } from '../src/lib/redact.js';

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
