import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('../../', import.meta.url));
const read = (path: string) => readFileSync(join(root, path), 'utf8').replace(/\r\n/g, '\n');
const folder = 'plugin/skills/tracking/references/';
const COLUMNS = ['Dato', 'Dónde buscarlo antes, en orden', 'Cuándo preguntarlo', 'Cómo', 'Si no llega'];
/** Las tablas de audit, events y health dicen además para qué se usa el dato y dónde se guarda. */
const LONG_COLUMNS = [
  'Dato',
  'Para qué',
  'Dónde buscarlo, en orden',
  'Cuándo preguntarlo',
  'Cómo preguntarlo',
  'Dónde se guarda',
  'Si no llega',
];
const cells = (line: string) =>
  line
    .slice(1, -1)
    .split('|')
    .map((cell) => cell.trim());
const table = (command: string) =>
  read(`${folder}interview-${command}.md`)
    .split('\n')
    .filter((line) => line.startsWith('|'))
    .map(cells);

describe('entrevista', () => {
  it.each(['client-context', 'fix', 'manage', 'publish', 'rollback', 'setup'])(
    'cada comando que pregunta tiene su tabla, sin huecos ni filas de lo que no se pregunta: %s',
    (command) => {
      const [header, , ...rows] = table(command);
      expect(header).toEqual(COLUMNS);
      expect(rows.length).toBeGreaterThan(0);
      for (const row of rows) {
        expect(row.length, row[0]).toBe(COLUMNS.length);
        expect(row.every(Boolean), row[0]).toBe(true);
        expect(row[2], row[0]).not.toMatch(/^No se pregunta/);
      }
    }
  );

  // Casi todo lo deciden sin preguntar, y la tabla lo dice.
  it.each(['audit', 'events', 'health'])('cada comando que casi no pregunta tiene su tabla completa: %s', (command) => {
    if (!existsSync(join(root, `${folder}interview-${command}.md`))) return;
    const [header, , ...rows] = table(command);
    expect(header).toEqual(LONG_COLUMNS);
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      expect(row.length, row[0]).toBe(LONG_COLUMNS.length);
      expect(row.every(Boolean), row[0]).toBe(true);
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
