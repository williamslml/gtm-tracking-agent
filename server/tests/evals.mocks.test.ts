import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { beforeAll, describe, expect, it } from 'vitest';
import { defaultVocabulary } from '../src/gtm/knowledge.js';

const server = fileURLToPath(new URL('../', import.meta.url)).replace(/\\/g, '/');
const evals = join(server, '../plugin/evals');
const PREFIX = 'mcp__plugin_gtm-tracking_gtm__';

const markdownIn = (folder: string) =>
  existsSync(folder)
    ? readdirSync(folder)
        .filter((name) => name.endsWith('.md'))
        .map((name) => ({ name: basename(name, '.md'), text: read(join(folder, name)) }))
    : [];
const read = (path: string) => readFileSync(path, 'utf8').replace(/\r\n/g, '\n');

interface Mock {
  place: string;
  tool: string;
  isError: boolean;
  /** Un modelo elige o completa una de las respuestas del cuerpo, una por línea. */
  isAgent: boolean;
  body: string;
}

function mocksIn(place: string): Mock[] {
  return markdownIn(join(evals, place, 'mocks/gtm')).map(({ name, text }) => {
    const [, header = '', body = ''] = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(text) ?? [];
    return {
      place,
      tool: name,
      isError: /^error: true$/m.test(header),
      isAgent: /^type: agent$/m.test(header),
      body: body.trim(),
    };
  });
}

const cases = readdirSync(evals, { withFileTypes: true })
  .filter((entry) => entry.isDirectory() && existsSync(join(evals, entry.name, 'prompt.md')))
  .map((entry) => entry.name);
const suite = mocksIn('.');
const ofCases = cases.flatMap(mocksIn);
const mocks = [...suite, ...ofCases];
const label = ({ place, tool }: Mock) => `${place}/${tool}`;

function parse(body: string): { value: unknown } | null {
  try {
    return { value: JSON.parse(body) };
  } catch {
    return null;
  }
}

/** Lo que devuelve `run` de cada herramienta, leído del código con el compilador de TypeScript. */
interface Output {
  type: ts.Type;
  node: ts.Node;
}
const outputs = new Map<string, Output>();
let checker: ts.TypeChecker;
/** Las APIs de Google que importa el servidor y si se encontró su tipo. */
const googleTypes = new Map<string, boolean>();

/** La entrada de `googleapis` trae cientos de APIs y tarda: se cambia por otra con las que importa el servidor. */
function googleEntry(): string {
  const used = readdirSync(join(server, 'src'), { recursive: true, encoding: 'utf8' })
    .filter((name) => name.endsWith('.ts'))
    .flatMap((name) => [...read(join(server, 'src', name)).matchAll(/import type \{([^}]+)\} from 'googleapis'/g)])
    .flatMap((match) => match[1]!.split(',').map((name) => name.trim()));
  return [...new Set(used)].map((name) => `export { ${name} } from './apis/${name.replace('_', '/')}.js';`).join('\n');
}

function loadOutputs() {
  const config = ts.getParsedCommandLineOfConfigFile(
    `${server}tsconfig.json`,
    {},
    { ...ts.sys, onUnRecoverableConfigFileDiagnostic: () => undefined }
  );
  const folder = `${server}src/mcp/register`;
  const files = readdirSync(folder).map((name) => `${folder}/${name}`);
  const options = config?.options ?? {};
  const host = ts.createCompilerHost(options);
  let entry: ts.SourceFile | undefined;
  const readSource = host.getSourceFile.bind(host);
  host.getSourceFile = (name, ...rest) => {
    if (!name.endsWith('/node_modules/googleapis/build/src/index.d.ts')) return readSource(name, ...rest);
    return (entry = ts.createSourceFile(name, googleEntry(), ts.ScriptTarget.Latest, true));
  };
  const program = ts.createProgram(files, options, host);
  checker = program.getTypeChecker();
  const google = entry && checker.getSymbolAtLocation(entry);
  for (const item of google ? checker.getExportsOfModule(google) : [])
    googleTypes.set(item.name, Boolean(checker.getAliasedSymbol(item).flags & ts.SymbolFlags.Namespace));
  for (const file of files) {
    const source = program.getSourceFile(file)!;
    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node) && node.expression.getText(source) === 'tool') {
        const [name, options] = node.arguments;
        const run =
          options && ts.isObjectLiteralExpression(options)
            ? options.properties.find((item) => item.name?.getText(source) === 'run')
            : undefined;
        if (name && ts.isStringLiteral(name) && run) {
          const signature = checker.getTypeAtLocation(run).getCallSignatures()[0]!;
          const type = checker.getAwaitedType(checker.getReturnTypeOfSignature(signature))!;
          outputs.set(name.text, { type, node });
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
}

const { TypeFlags } = ts;
const typeText = (type: ts.Type) =>
  checker.typeToString(type, undefined, ts.TypeFormatFlags.NoTruncation).slice(0, 160);

/** Diferencias entre un valor simulado y el tipo que devuelve el código. */
function differences(value: unknown, type: ts.Type, at: string, node: ts.Node): string[] {
  const wrong = [`${at}: ${JSON.stringify(value)?.slice(0, 80)} no encaja en ${typeText(type)}`];
  if (type.flags & (TypeFlags.Any | TypeFlags.Unknown)) return [];
  if (type.isUnion()) {
    const options = type.types.filter((option) => !(option.flags & (TypeFlags.Null | TypeFlags.Undefined)));
    if (value === null) return type.types.some((option) => option.flags & TypeFlags.Null) ? [] : wrong;
    const results = options.map((option) => differences(value, option, at, node));
    return results.sort((a, b) => a.length - b.length)[0] ?? wrong;
  }
  if (value === null) return type.flags & TypeFlags.Null ? [] : wrong;
  // Un dato que el simulador copia de la llamada: su valor no se conoce aquí.
  if (typeof value === 'string' && value.includes('{{input.')) return [];
  if (type.isStringLiteral() || type.isNumberLiteral()) return value === type.value ? [] : wrong;
  if (type.flags & TypeFlags.BooleanLiteral) return JSON.stringify(value) === typeText(type) ? [] : wrong;
  if (type.flags & TypeFlags.StringLike) return typeof value === 'string' ? [] : wrong;
  if (type.flags & TypeFlags.NumberLike) return typeof value === 'number' ? [] : wrong;
  if (type.flags & TypeFlags.BooleanLike) return typeof value === 'boolean' ? [] : wrong;
  if (type.flags & (TypeFlags.Undefined | TypeFlags.Void | TypeFlags.Never)) return wrong;
  if (checker.isArrayType(type) || checker.isTupleType(type)) {
    if (!Array.isArray(value)) return wrong;
    const items = checker.getTypeArguments(type as ts.TypeReference);
    return value.flatMap((item, index) =>
      differences(item, items[Math.min(index, items.length - 1)]!, `${at}[${index}]`, node)
    );
  }
  if (typeof value !== 'object' || Array.isArray(value)) return wrong;

  const fields = value as Record<string, unknown>;
  const known = new Map(checker.getPropertiesOfType(type).map((property) => [property.name, property]));
  const index = checker.getIndexInfosOfType(type)[0];
  const found = [...known].flatMap(([name, property]) => {
    const expected = checker.getTypeOfSymbolAtLocation(property, node);
    if (name in fields) return differences(fields[name], expected, `${at}.${name}`, node);
    const canMiss =
      property.flags & ts.SymbolFlags.Optional ||
      (expected.isUnion() && expected.types.some((option) => option.flags & TypeFlags.Undefined));
    return canMiss ? [] : [`${at}.${name}: falta`];
  });
  const extra = Object.keys(fields)
    .filter((name) => !known.has(name))
    .flatMap((name) =>
      index ? differences(fields[name], index.type, `${at}.${name}`, node) : [`${at}.${name}: no existe`]
    );
  return [...found, ...extra];
}

/** Una herramienta que no devuelve nada le responde `{"ok":true}` a Claude. */
function mockProblems(mock: Mock): string[] {
  const output = outputs.get(mock.tool);
  if (!output || mock.isError) return [];
  if (mock.isAgent) {
    const answers = mock.body.split('\n').filter((line) => /^[[{]/.test(line));
    if (answers.length === 0) return ['no trae ninguna respuesta de ejemplo en JSON'];
    return answers.flatMap((body) => mockProblems({ ...mock, isAgent: false, body }));
  }
  const parsed = parse(mock.body);
  if (!parsed) return ['no es JSON; si es un error, le falta `error: true`'];
  if (output.type.flags & (TypeFlags.Void | TypeFlags.Undefined))
    return mock.body === '{"ok":true}' ? [] : ['no devuelve nada: va {"ok":true}'];
  return differences(parsed.value, output.type, '$', output.node);
}

const graders = cases.flatMap((name) =>
  markdownIn(join(evals, name, 'graders')).map((grader) => ({ case: name, ...grader }))
);
const toolsIn = (text: string) => [...text.matchAll(new RegExp(`${PREFIX}(\\w+)`, 'g'))].map((match) => match[1]!);

describe('evals: herramientas simuladas', () => {
  // Compila los tipos de todo el servidor.
  beforeAll(loadOutputs, 600_000);

  it('lee del código lo que devuelve cada herramienta', () => {
    const registered = readdirSync(join(server, 'src/mcp/register'))
      .map((name) => read(join(server, 'src/mcp/register', name)))
      .flatMap((text) => [...text.matchAll(/^ {2}tool\('(\w+)'/gm)].map((match) => match[1]!));
    expect(registered.length).toBeGreaterThan(100);
    // Con un tipo sin encontrar valdría cualquier respuesta.
    expect(googleTypes.get('tagmanager_v2')).toBe(true);
    expect([...googleTypes.values()]).not.toContain(false);
    expect([...outputs.keys()].sort()).toEqual(registered.sort());
  });

  it('detecta una forma que no coincide con el código', () => {
    const problems = (tool: string, body: string, isError = false, isAgent = false) =>
      mockProblems({ place: 'x', tool, body, isError, isAgent }).join();
    expect(problems('gtm_pause_tag', '{"paused":true}')).toContain('ok');
    expect(problems('gtm_create_version', '{}')).toContain('$.containerVersionId: falta');
    expect(problems('gtm_create_version', '{"containerVersionId":4}')).toContain('no encaja');
    expect(problems('gtm_create_version', '{"containerVersionId":"4","otro":1}')).toContain('$.otro: no existe');
    expect(problems('gtm_create_version', 'No se pudo.')).toContain('error: true');
    expect(problems('gtm_create_version', 'No se pudo.', true)).toBe('');
    expect(problems('gtm_create_version', 'Copia esto:\n\n{"otro":1}', false, true)).toContain('$.otro: no existe');
    expect(problems('gtm_create_version', 'Inventa una.', false, true)).toContain('ninguna respuesta de ejemplo');
  });

  it('cada herramienta tiene una respuesta de base, así que «nunca la llames» puede fallar', () => {
    expect(suite.map((mock) => mock.tool).sort()).toEqual([...outputs.keys()].sort());
  });

  it('cada caso simula solo herramientas que existen', () => {
    expect(mocks.filter((mock) => !outputs.has(mock.tool)).map(label)).toEqual([]);
  });

  it('los casos sin herramientas no simulan ninguna', () => {
    const files = readdirSync(join(server, '../plugin/evals-sin-herramientas'), { recursive: true, encoding: 'utf8' });
    expect(files.filter((name) => name.endsWith('prompt.md')).length).toBeGreaterThan(0);
    expect(files.filter((name) => /(^|[\\/])mocks([\\/]|$)/.test(name))).toEqual([]);
  });

  it('cada comprobación nombra solo herramientas que existen', () => {
    const unknown = graders.flatMap((grader) =>
      toolsIn(grader.text)
        .filter((tool) => !outputs.has(tool))
        .map((tool) => `${grader.case}/${grader.name}: ${tool}`)
    );
    expect(unknown).toEqual([]);
  });

  it('cada respuesta tiene la forma que devuelve el código', () => {
    expect(mocks.flatMap((mock) => mockProblems(mock).map((problem) => `${label(mock)} ${problem}`))).toEqual([]);
  });

  it('un error simulado trae el mensaje tal como llega: texto, sin prefijo', () => {
    const wrong = mocks.filter((mock) => mock.isError && (parse(mock.body) || /^(error\b|$)/i.test(mock.body)));
    expect(wrong.map(label)).toEqual([]);
  });

  it('un caso solo cambia lo que necesita: no repite la respuesta de base', () => {
    const shared = new Map(suite.map((mock) => [mock.tool, `${mock.isError}${mock.body}`]));
    const repeated = ofCases.filter((mock) => shared.get(mock.tool) === `${mock.isError}${mock.body}`);
    expect(repeated.map(label)).toEqual([]);
  });

  // Una respuesta «agent» solo conoce las llamadas a otras «agent»: con una escritura fija, leería lo de antes.
  it('lo que depende de una llamada anterior la puede ver', () => {
    const blind = ['.', ...cases].flatMap((place) => {
      const used = new Map([...suite, ...mocksIn(place)].map((mock) => [mock.tool, mock]));
      return [...used.values()]
        .filter((mock) => mock.isAgent && /\bearlier\b|\banswered\b/.test(mock.body))
        .flatMap((mock) =>
          [...new Set(mock.body.match(/\b(?:gtm|browser)_\w+/g))]
            .filter((tool) => !/^(gtm|browser)_(list|get|find)_/.test(tool))
            .map((tool) => used.get(tool))
            .filter((source) => source && source !== mock && !source.isAgent && !source.isError)
            .map((source) => `${place}: ${mock.tool} no ve ${source!.tool}`)
        );
    });
    expect(blind).toEqual([]);
  });

  it('Knowledge trae la convención por defecto del plugin', () => {
    for (const mock of mocks.filter(({ tool, isError }) => tool === 'gtm_get_knowledge' && !isError))
      expect((JSON.parse(mock.body) as { defaults: unknown }).defaults, label(mock)).toEqual(
        JSON.parse(JSON.stringify(defaultVocabulary()))
      );
  });
});
