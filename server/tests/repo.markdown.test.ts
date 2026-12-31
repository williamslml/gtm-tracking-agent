import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { checkMarkdown } from '../../scripts/check-markdown.mjs';

const root = mkdtempSync(join(tmpdir(), 'gtm-markdown-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

function check(file: string, text: string): string[] {
  mkdirSync(dirname(join(root, file)), { recursive: true });
  writeFileSync(join(root, file), text);
  return checkMarkdown(root, file);
}

describe('revisión de los .md', () => {
  it('acepta un archivo correcto, con anclas con tildes, repetidas y ejemplos dentro de un bloque', () => {
    check('docs/otro.md', '# Otro\n\n## Límites reales\n\n## Límites reales\n');
    const text = [
      '# Guía',
      '',
      '[a](otro.md#límites-reales) [b](otro.md#l%C3%ADmites-reales-1) [c](#guía) [d](https://ejemplo.com/x.md)',
      '',
      '`[no es un enlace](nada.md)`',
      '',
      '```markdown',
      '# Otro título',
      '[roto](nada.md)',
      '```',
    ].join('\n');
    expect(check('docs/guia.md', text)).toEqual([]);
  });

  it('señala enlaces, anclas, títulos, saltos y bloques, con su línea', () => {
    const text = '# Uno\n\n[x](nada.md)\n\n[y](#nada)\n\n### Salto\n\n# Dos\n\n```\nhola\n```\n\n```js\n';
    expect(check('malo.md', text)).toEqual([
      'malo.md:1: debe tener un solo H1 y tiene 2',
      'malo.md:3: enlace roto: nada.md',
      'malo.md:5: ancla rota: #nada',
      'malo.md:7: salta de H1 a H3',
      'malo.md:11: bloque de código sin lenguaje',
      'malo.md:15: bloque de código sin cerrar',
    ]);
  });

  it('exige el frontmatter de una skill y un YAML que se pueda leer', () => {
    const file = 'plugin/skills/uno/SKILL.md';
    expect(check(file, '# Uno\n')).toEqual([`${file}:1: falta el frontmatter`]);
    expect(check(file, '---\nname: otro\ndescription: Hace esto: aquello\n---\n\n# Uno\n')).toEqual([
      `${file}:1: "name" es otro y la carpeta uno`,
      `${file}:3: "description" necesita comillas: tiene «: » o « #»`,
    ]);
    expect(check(file, '---\nname: uno\n---\n\n# Uno\n')).toEqual([`${file}:1: falta "description" en el frontmatter`]);
    expect(check(file, '---\nname: uno\ndescription: Hace esto.\nmetadata:\n  a: 1\n---\n\n# Uno\n')).toEqual([]);
  });

  it('en las evals revisa el frontmatter y no el texto simulado', () => {
    expect(check('plugin/evals/uno/prompt.md', '[x](nada.md)\n')).toEqual([]);
    expect(check('plugin/evals-sin-herramientas/uno/prompt.md', '[x](nada.md)\n')).toEqual([]);
    expect(check('plugin/evals/uno/prompt.md', '---\nname: uno\nhola\n')).toEqual([
      'plugin/evals/uno/prompt.md:1: el frontmatter no se cierra',
    ]);
  });
});
