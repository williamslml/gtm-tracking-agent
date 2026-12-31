import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('../../', import.meta.url));
const read = (path: string) => readFileSync(join(root, path), 'utf8').replace(/\r\n/g, '\n');
const COMMANDS = ['audit', 'client-context', 'events', 'fix', 'health', 'manage', 'publish', 'rollback', 'setup'];
const COLUMNS = [
  'Dato',
  'Para qué',
  'Dónde buscarlo, en orden',
  'Cuándo preguntarlo',
  'Cómo preguntarlo',
  'Dónde se guarda',
  'Si no llega',
];

const reference = read('plugin/skills/tracking/references/interview.md');
const cells = (line: string) =>
  line
    .slice(1, -1)
    .split('|')
    .map((cell) => cell.trim());
/** Las filas de la tabla de cada comando, sin encabezado ni separador. */
const tables = new Map(
  reference
    .split('\n### ')
    .slice(1)
    .map((block) => {
      const rows = block
        .split('\n## ')[0]!
        .split('\n')
        .filter((line) => line.startsWith('|'));
      return [block.split('\n')[0]!.trim(), { header: cells(rows[0] ?? '||'), rows: rows.slice(2).map(cells) }];
    })
);

describe('entrevista', () => {
  it('tiene una tabla por comando, con todas las columnas llenas', () => {
    expect([...tables.keys()].sort()).toEqual(COMMANDS);
    for (const [command, { header, rows }] of tables) {
      expect(header, command).toEqual(COLUMNS);
      expect(rows.length, command).toBeGreaterThan(0);
      for (const row of rows) {
        expect(row.length, `${command}: ${row[0]}`).toBe(COLUMNS.length);
        expect(
          row.filter((cell) => !cell),
          `${command}: ${row[0]}`
        ).toEqual([]);
      }
    }
  });

  it('la skill común la enlaza desde donde se decide preguntar', () => {
    const main = read('plugin/skills/tracking/SKILL.md');
    const section = main.split('\n## Cuándo preguntar\n')[1]!.split('\n## ')[0]!;
    expect(section).toContain('references/interview.md');
  });

  it.each([
    'entrevista-nada-que-preguntar',
    'entrevista-un-dato',
    'entrevista-cliente-nuevo',
    'entrevista-dato-guardado',
    'entrevista-no-sabe',
    'entrevista-cancela',
    'entrevista-respuesta-a-medias',
    'entrevista-url-invalida',
    'entrevista-contradice-lo-leido',
    'entrevista-nadie-responde',
  ])('el eval %s tiene pedido y comprobaciones', (name) => {
    expect(read(`plugin/evals/${name}/prompt.md`)).toMatch(/^---\ndescription: .+\nmax_turns: \d+\n/);
    expect(read(`plugin/evals/${name}/graders/preguntas.md`)).toContain('type: llm');
  });
});
