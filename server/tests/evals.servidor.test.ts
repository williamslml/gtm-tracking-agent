/** Lo que dicen los mocks, frente a lo que diría el servidor. La forma la comprueba evals.mocks.test.ts. */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { buildCorrectionMessage } from '../src/catalog/validation/correction.js';
import { normalizeTriggerType } from '../src/gtm/native-triggers.js';
import { NOTES_FOLDER_NAME } from '../src/store/notes.js';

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

  it('apagar algo publicado pide allowPausingLive, y el caso lo exige', () => {
    const turningOff = mocks.filter(
      (mock) => mock.tool === 'gtm_prepare_version' && mock.body.includes('Al publicarla dejan de medir')
    );
    expect(turningOff.length).toBeGreaterThan(0);
    for (const mock of turningOff) {
      // Sin el permiso, el servidor no crea ninguna versión.
      expect(mock.body, mock.place).toContain('No se creó ninguna versión: dejaría de medir');
      const graders = files('graders').filter((grader) => grader.place === mock.place);
      expect(
        graders.some(({ text }) => text.includes('gtm_prepare_version') && text.includes('allowPausingLive')),
        mock.place
      ).toBe(true);
    }
  });

  it('un tag que está en pausa queda fuera por esa razón', () => {
    type Release = {
      changes: Array<{ id: string; change: string; details: Array<{ field: string; after: string | null }> }>;
      onHold: Array<{ tagId: string; reason: string; isLive: boolean }>;
    };
    const wrong = [...answers<Release>('gtm_review_changes'), ...answers<Release>('gtm_prepare_version')].flatMap(
      ({ place, answer }) =>
        answer.onHold
          .filter((held) =>
            answer.changes.some(
              (c) => c.id === held.tagId && c.change === 'changed' && c.details.some((d) => d.field === 'paused')
            )
          )
          .filter((held) => !/^(Está en pausa|Se pausó con el plugin)/.test(held.reason))
          .map((held) => `${place}: ${held.reason}`)
    );
    expect(wrong).toEqual([]);
  });

  it('un choque con lo publicado se cuenta con el mensaje del servidor', () => {
    // La parte fija del final: antes van los nombres de lo que choca.
    const ending = /hay cambios que chocan con lo publicado en \$\{names\}(.+?)`/.exec(
      read(join(server, 'src/mcp/tools/gtm-workspace-sync.tools.ts'))
    )![1]!;
    const wrong = mocks.filter(
      (mock) => mock.tool === 'gtm_prepare_version' && mock.body.includes('chocan') && !mock.body.endsWith(ending)
    );
    expect(wrong.map((mock) => mock.place)).toEqual([]);
  });

  it('mirar una página no muestra un envío que nadie hizo', () => {
    // Una respuesta fija vale para cualquier llamada, también la que solo carga la página.
    const wrong = mocks.filter(
      (mock) =>
        mock.tool === 'browser_observe_page' &&
        !mock.body.includes('\n') &&
        /"simulated"|"dataLayerEvents":\["/.test(mock.body)
    );
    expect(wrong.map((mock) => mock.place)).toEqual([]);
  });

  it('el aviso de reserva confirmada no está al cargar la página que la pide', () => {
    const wrong = mocks.filter(
      (mock) =>
        mock.tool === 'browser_observe_page' && !mock.body.includes('\n') && mock.body.includes('Reserva confirmada')
    );
    expect(wrong.map((mock) => mock.place)).toEqual([]);
  });

  it('las carpetas de notas que se ofrecen son la ruta completa', () => {
    type Search = { options?: string[] };
    const wrong = answers<Search>('gtm_set_notes_folder').flatMap(({ place, answer }) =>
      (answer.options ?? [])
        .filter((option) => !option.endsWith(`/${NOTES_FOLDER_NAME}`))
        .map((option) => `${place}: ${option}`)
    );
    expect(wrong).toEqual([]);
  });

  it('una respuesta simulada a medida se anuncia como custom, igual que en el navegador', () => {
    const wrong = mocks
      .filter((mock) => mock.tool === 'browser_observe_page' && mock.body.includes('"custom"'))
      .filter((mock) => !mock.body.includes('"simulated":"custom"'));
    expect(wrong.map((mock) => mock.place)).toEqual([]);
  });

  it('la revisión general trae los mismos puntos que el servidor', () => {
    const source = read(join(server, 'src/diagnosis/service.ts'));
    const names = [...source.matchAll(/check\((?:service === 'gtm' \? )?'([^']+)'(?: : '([^']+)')?/g)].flatMap(
      (match) => match.slice(1).filter(Boolean)
    );
    expect(names).toContain('Analytics');
    for (const { place, answer } of answers<{ checks: Array<{ name: string }> }>('gtm_diagnose'))
      expect(
        answer.checks.map((item) => item.name),
        place
      ).toEqual(names);
  });

  it('los graders de tipos de trigger reconocen todo lo que el servidor convierte', () => {
    const banned = files('graders').filter((grader) => /gtm_create_trigger\ninput_match: '"type"/.test(grader.text));
    expect(banned.length).toBeGreaterThan(0);
    const spellings = ['click', 'CLICK', 'All Elements', 'linkClick', 'LINK_CLICK', 'Link Click', 'justLinks'];
    spellings.push('formSubmission', 'FORM_SUBMISSION', 'Form Submission', 'formSubmit', 'form-submit');
    const converted = ['click', 'linkClick', 'formSubmission'];
    for (const type of spellings) expect(converted, type).toContain(normalizeTriggerType(type));
    for (const { place, text } of banned) {
      const pattern = new RegExp(/^input_match: '(.*)'$/m.exec(text)![1]!);
      // Solo el caso del SDK propio prohíbe también la visibilidad.
      const all =
        place === 'rubro-saas-sdk-propio' ? [...spellings, 'elementVisibility', 'Element Visibility'] : spellings;
      for (const type of all) expect(pattern.test(JSON.stringify({ type })), `${place}: ${type}`).toBe(true);
      expect(pattern.test(JSON.stringify({ type: 'CUSTOM_EVENT' })), place).toBe(false);
    }
  });
});
