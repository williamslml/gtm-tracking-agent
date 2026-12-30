/** Lo que dicen los mocks, frente a lo que diría el servidor. La forma la comprueba evals.mocks.test.ts. */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { buildCorrectionMessage } from '../src/catalog/validation/correction.js';

const server = fileURLToPath(new URL('../', import.meta.url));
const evals = join(server, '../plugin/evals');
const read = (path: string) => readFileSync(path, 'utf8').replace(/\r\n/g, '\n');

/** Los archivos de una carpeta de cada caso y de la base (`.`). */
const files = (folder: string) =>
  readdirSync(evals).flatMap((place) => {
    const path = join(evals, place, folder);
    return existsSync(path)
      ? readdirSync(path)
          .filter((name) => name.endsWith('.md'))
          .map((name) => ({ place, name: name.slice(0, -3), text: read(join(path, name)) }))
      : [];
  });
const base = existsSync(join(evals, 'mocks/gtm'))
  ? readdirSync(join(evals, 'mocks/gtm'))
      .filter((name) => name.endsWith('.md'))
      .map((name) => ({ place: '.', name: name.slice(0, -3), text: read(join(evals, 'mocks/gtm', name)) }))
  : [];

const mocks = [...base, ...files('mocks/gtm')].map(({ place, name, text }) => {
  const [, header = '', body = ''] = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(text) ?? [];
  return { place, tool: name, isError: /^error: true$/m.test(header), body: body.trim() };
});

/** Las respuestas en JSON de una herramienta: un mock de tipo `agent` trae varias, una por línea. */
const answers = <T>(tool: string) =>
  mocks
    .filter((mock) => mock.tool === tool && !mock.isError)
    .flatMap((mock) =>
      mock.body
        .split('\n')
        .filter((line) => /^[[{]/.test(line))
        .map((line) => ({ place: mock.place, answer: JSON.parse(line) as T }))
    );

describe('evals: los mocks dicen lo que diría el servidor', () => {
  it('pedir una corrección termina con la misma orden sobre publicar', () => {
    const closing = buildCorrectionMessage([]).split('\n\n').at(-1)!;
    const wrong = answers<{ context: string }>('gtm_start_correction').filter(
      ({ answer }) => /publi/i.test(answer.context) && !answer.context.endsWith(closing)
    );
    expect(wrong.map(({ place }) => place)).toEqual([]);
  });

  it('lo que queda fuera sin apagar nada es nuevo, y la versión lo lleva en pausa', () => {
    type Change = { id: string; change: string };
    type Release = { changes: Change[]; onHold: Array<{ tagId: string; isLive: boolean }> };
    const reviews = answers<Release>('gtm_review_changes');
    // Publicado y cambiado sin prueba: el servidor lo daría como `isLive: true`.
    const changedButNotLive = reviews.flatMap(({ place, answer }) =>
      answer.onHold
        .filter((held) => !held.isLive && answer.changes.some((c) => c.id === held.tagId && c.change !== 'added'))
        .map((held) => `${place}/${held.tagId}`)
    );
    expect(changedButNotLive).toEqual([]);
    const missing = answers<Release>('gtm_prepare_version').flatMap(({ place, answer }) =>
      answer.onHold
        .filter((held) => !held.isLive && !answer.changes.some((c) => c.id === held.tagId && c.change === 'added'))
        .map((held) => `${place}/${held.tagId}`)
    );
    expect(missing).toEqual([]);
  });
});
