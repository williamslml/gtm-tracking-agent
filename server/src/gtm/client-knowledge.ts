/**
 * Lo aprendido del código y del mapa de un cliente, en `scripts.md` y `map.md`. La carpeta de notas
 * es compartida: aquí solo llega lo ya saneado, y al leer se vuelve a mirar porque otros la editan.
 */
import { redactSecrets } from '../lib/redact.js';
import { paginate } from '../mcp/tool.js';
import { readSectionTable, removeSectionTable, writeSectionTable } from '../store/markdown.js';
import { clientNotePath, noteHeader, readNote, updateNote } from '../store/notes.js';
import type { ClientAnalysis, PropertyStyle } from './client-analysis.js';
import { summarizePatterns, type ScriptProfile } from './code-style.js';
import { isInstructionLike } from './style.js';

export const PATTERNS = 'Patrones · cliente';
export const RELATIONS = 'Contenedores · cliente';
export const DUPLICATES = 'Duplicados · cliente';
export const WEBS = 'GA4 · cliente';
export const piecesHeading = (alias: string) => `${alias} · piezas`;

export type Part = 'code' | 'map';

const MAX_ROWS = 300;
const PATTERN_HEADERS = ['Aspecto', 'Patrón', 'En cuántos', 'Ejemplo'];
const SCRIPT_HEADERS = [
  'Script',
  'Tipo',
  'Lee',
  'Transforma',
  'Envía',
  'Cuida',
  'Organiza',
  'No copiar',
  'Carga',
  'Usos',
];
const MAP_HEADERS = [
  'Acción',
  'Evento',
  'Plataforma',
  'Datos',
  'Conversión',
  'Consentimiento',
  'Cómo se detecta',
  'Tag',
  'Web en GA4',
];

const PIECE_HEADERS = ['Aspecto', 'Detalle'];
const RELATION_HEADERS = ['Evento', 'Lo genera', 'Lo envía'];
const DUPLICATE_HEADERS = ['Evento', 'Plataforma', 'Tags'];
const WEB_HEADERS = ['GA4', 'Web', 'Eventos'];

const scriptsTemplate = () =>
  noteHeader(
    'Código propio',
    'Cómo arma este cliente su HTML personalizado y sus variables de JavaScript, para escribir código nuevo a su manera. Las tablas se reescriben al volver a aprender con `/gtm-tracking:client-context`; lo que escribas fuera se conserva. «No copiar» son costumbres que no conviene repetir. Aquí no va código completo: cada ejemplo es una línea del código, sin correos, credenciales ni números largos.'
  );
const mapTemplate = () =>
  noteHeader(
    'Mapa de medición',
    'Qué acción dispara cada envío, con qué nombre y datos llega a cada plataforma, y cómo se reparten el trabajo los contenedores. Sale de lo publicado y de GA4: «sin dato» es que ahí no está. Las tablas se reescriben al volver a aprender; lo que escribas fuera se conserva.'
  );

const list = (items: readonly string[]) => items.join(', ');

const scriptRow = (script: ScriptProfile) => [
  script.name,
  script.kind,
  list(script.reads),
  list(script.transforms),
  list(script.sends),
  list(script.optimizes),
  list(script.organizes),
  list(script.avoid),
  list(script.loads),
  [script.usedBy > 1 ? `lo usan ${script.usedBy}` : '', script.copies > 1 ? `copiado en ${script.copies}` : '']
    .filter(Boolean)
    .join(', '),
];

/**
 * Reescribe lo generado de las dos notas. `read` son las propiedades que se pudieron leer: lo de las
 * demás se conserva, igual que lo del cliente si falta alguna. Devuelve lo que no cupo.
 */
export function saveKnowledge(client: string, analysis: ClientAnalysis, read: readonly PropertyStyle[]): string[] {
  const isComplete = read.length === analysis.properties.length;
  const omitted: string[] = [];
  const capped = <T>(what: string, rows: T[]): T[] => {
    if (rows.length > MAX_ROWS) omitted.push(`${what}: se guardan ${MAX_ROWS} de ${rows.length} filas.`);
    return rows.slice(0, MAX_ROWS);
  };
  const aliases = read.map((property) => property.propertyAlias);
  const scriptsOf = (alias: string) => analysis.code.scripts.filter((script) => script.propertyAlias === alias);
  const scriptsFile = clientNotePath(client, 'scripts');
  if (aliases.length === 0) return omitted;

  if (analysis.code.scripts.length > 0 || readNote(scriptsFile) !== null) {
    updateNote(scriptsFile, scriptsTemplate(), (current) => {
      let text = current;
      if (isComplete) {
        const rows = summarizePatterns(analysis.code.scripts).map((item) => [
          item.aspect,
          item.pattern,
          String(item.count),
          item.example ? `\`${item.example}\`` : '',
        ]);
        text = writeSectionTable(text, PATTERNS, { headers: PATTERN_HEADERS, rows });
      }
      for (const alias of aliases) {
        const scripts = scriptsOf(alias);
        text =
          scripts.length > 0
            ? writeSectionTable(text, alias, {
                headers: SCRIPT_HEADERS,
                rows: capped(`scripts.md, ${alias}`, scripts).map(scriptRow),
              })
            : removeSectionTable(text, alias, SCRIPT_HEADERS);
      }
      return text;
    });
  }

  updateNote(clientNotePath(client, 'map'), mapTemplate(), (current) => {
    let text = current;
    for (const alias of aliases) {
      const rows = analysis.map.rows.filter((row) => row.propertyAlias === alias);
      text = writeSectionTable(text, alias, {
        headers: MAP_HEADERS,
        rows: capped(`map.md, ${alias}`, rows).map((row) => [
          row.action,
          row.event,
          row.platform,
          list(row.data),
          row.conversion,
          row.consent,
          row.detection,
          row.tag,
          row.web,
        ]),
      });
      text = writeSectionTable(text, piecesHeading(alias), {
        headers: PIECE_HEADERS,
        rows: analysis.map.pieces[alias] ?? [],
      });
    }
    if (!isComplete) return text;
    const client = (heading: string, headers: string[], rows: string[][]) => {
      text =
        rows.length > 0
          ? writeSectionTable(text, heading, { headers, rows: capped(`map.md, ${heading}`, rows) })
          : removeSectionTable(text, heading, headers);
    };
    client(
      RELATIONS,
      RELATION_HEADERS,
      analysis.map.relations.map((item) => [
        item.event,
        list(item.definedBy) || 'el código del sitio',
        list(item.sentBy) || 'nadie',
      ])
    );
    client(
      DUPLICATES,
      DUPLICATE_HEADERS,
      analysis.map.duplicates.map((item) => [item.event, item.platform, list(item.tags)])
    );
    client(
      WEBS,
      WEB_HEADERS,
      analysis.map.webs.map((item) => [
        item.ga4,
        item.host,
        list(item.events.map((event) => `${event.name} (${event.count})`)),
      ])
    );
    return text;
  });
  return omitted;
}

/** Una celda que alguien pudo editar a mano: sin credenciales, y oculta si da órdenes. */
const screen = (cell: string) =>
  isInstructionLike(cell.replace(/`/g, ' ')) ? '(oculto: parece una instrucción)' : redactSecrets(cell);

function rowsOf(
  text: string | null,
  heading: string,
  headers: readonly string[]
): { headers: string[]; rows: string[][] } {
  const table = readSectionTable(text ?? '', heading, headers);
  return { headers: (table?.headers ?? []).map(screen), rows: (table?.rows ?? []).map((row) => row.map(screen)) };
}

export interface Learned {
  /** null: todavía no se aprendió. */
  code: { scripts: number; patterns: string[] } | null;
  map: { rows: number } | null;
}

/** Lo justo para saber qué hay: el detalle se pide por partes. */
export function readLearned(client: string, alias: string): Learned {
  const scripts = readNote(clientNotePath(client, 'scripts'));
  const map = readNote(clientNotePath(client, 'map'));
  return {
    code:
      scripts === null
        ? null
        : {
            scripts: rowsOf(scripts, alias, SCRIPT_HEADERS).rows.length,
            patterns: rowsOf(scripts, PATTERNS, PATTERN_HEADERS).rows.map(
              ([aspect = '', pattern = '', count = '']) => `${aspect}: ${pattern} (${count})`
            ),
          },
    map: map === null ? null : { rows: rowsOf(map, alias, MAP_HEADERS).rows.length },
  };
}

export function readKnowledgePart(
  client: string,
  alias: string,
  part: Part,
  page: { offset?: number; limit?: number }
) {
  const text = readNote(clientNotePath(client, part === 'code' ? 'scripts' : 'map'));
  const { headers, rows } = rowsOf(text, alias, part === 'code' ? SCRIPT_HEADERS : MAP_HEADERS);
  const first = !page.offset;
  return {
    part,
    learned: text !== null,
    headers,
    ...paginate(rows, page),
    ...(first && part === 'code' ? { patterns: rowsOf(text, PATTERNS, PATTERN_HEADERS).rows } : {}),
    ...(first && part === 'map'
      ? {
          pieces: rowsOf(text, piecesHeading(alias), PIECE_HEADERS).rows,
          relations: rowsOf(text, RELATIONS, RELATION_HEADERS).rows,
          duplicates: rowsOf(text, DUPLICATES, DUPLICATE_HEADERS).rows,
          webs: rowsOf(text, WEBS, WEB_HEADERS).rows,
        }
      : {}),
  };
}
