/**
 * Las reglas del correo (`shared/account-rules/`) se copian a cada app porque cada
 * una se despliega por separado. Esta prueba falla si alguna copia difiere de la
 * fuente (arreglo: `npm run sync:account-rules`) y comprueba que todas respondan igual.
 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';

/* eslint-disable @typescript-eslint/no-explicit-any -- módulos sin tipos. */
const load = createRequire(import.meta.url);
const ROOT = path.resolve(__dirname, '..', '..', '..');
const sync: any = load(path.join(ROOT, 'scripts', 'sync-account-rules.cjs'));
/* eslint-enable @typescript-eslint/no-explicit-any */

type Rules = {
  normalizeEmail: (value: unknown) => string | null;
  emailProblem: (value: unknown) => string | null;
  isPersonalEmailDomain: (domain: string) => boolean;
};

async function allCopies(): Promise<Array<[string, Rules]>> {
  const copies: Array<[string, Rules]> = [['fuente', await import(pathToFileURL(path.join(ROOT, 'shared', 'account-rules', 'email-rules.js')).href)]];
  for (const target of sync.ESM_TARGETS as string[]) {
    copies.push([target, await import(pathToFileURL(path.join(ROOT, target, 'email-rules.js')).href)]);
  }
  copies.push([sync.CJS_TARGET, load(path.join(ROOT, sync.CJS_TARGET))]);
  return copies;
}

describe('copias de las reglas del correo', () => {
  it('cada copia es idéntica a la fuente', () => {
    const expected: Map<string, string> = sync.expectedFiles(ROOT);
    expect(expected.size).toBe(7);
    for (const [relative, content] of expected) {
      expect(readFileSync(path.join(ROOT, relative), 'utf8'), relative).toBe(content);
    }
  });

  it.each([
    [' Persona@Empresa.COM ', 'persona@empresa.com', null],
    ['José@Bücher.de', 'josé@xn--bcher-kva.de', null],
    ['josé@xn--bcher-kva.de', 'josé@xn--bcher-kva.de', null],
    ['ana@ＥＭＰＲＥＳＡ.com', 'ana@empresa.com', null],
    ['ñandú@correo.empresa.com.ar', 'ñandú@correo.empresa.com.ar', null],
    ['persona@gmail.com', 'persona@gmail.com', null],
    ['persona@googlemail.com', 'persona@googlemail.com', null],
    ['persona@outlook.empresa.com', 'persona@outlook.empresa.com', null],
    ['persona@empresa.live', 'persona@empresa.live', null],
    ['persona@hotmail.es', 'persona@hotmail.es', 'email_domain_not_allowed'],
    ['persona@yahoo.com.mx', 'persona@yahoo.com.mx', 'email_domain_not_allowed'],
    ['persona@outlook.es', 'persona@outlook.es', 'email_domain_not_allowed'],
    ['persona@mail.yahoo.com', 'persona@mail.yahoo.com', 'email_domain_not_allowed'],
    ['persona@live.co.uk', 'persona@live.co.uk', 'email_domain_not_allowed'],
    ['persona@protonmail.ch', 'persona@protonmail.ch', 'email_domain_not_allowed'],
    ['persona@icloud.com', 'persona@icloud.com', 'email_domain_not_allowed'],
    ['persona@me.com', 'persona@me.com', 'email_domain_not_allowed'],
    ['persona@gmx.de', 'persona@gmx.de', 'email_domain_not_allowed'],
    ['sin-arroba', null, 'invalid_email'],
    ['persona@empresa', null, 'invalid_email'],
    ['persona@1.2.3.4', null, 'invalid_email'],
    ['persona@empresa.com.', null, 'invalid_email'],
    ['per sona@empresa.com', null, 'invalid_email'],
    ['persona@em/presa.com', null, 'invalid_email'],
    [`${'a'.repeat(65)}@empresa.com`, null, 'invalid_email'],
    [42, null, 'invalid_email'],
  ])('%s → %s, %s en todas las copias', async (input, normalized, problem) => {
    for (const [name, rules] of await allCopies()) {
      expect(rules.normalizeEmail(input), name).toBe(normalized);
      expect(rules.emailProblem(input), name).toBe(problem);
    }
  });
});
