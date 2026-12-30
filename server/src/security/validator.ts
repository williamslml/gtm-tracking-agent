/**
 * Revisa la sintaxis, que sea ES5 (`es5.ts`) y la seguridad del JavaScript antes de enviarlo a GTM. Es la
 * primera línea de defensa, no una garantía: la revisión de una persona sigue siendo obligatoria.
 *
 * Los errores de sintaxis y lo que no es ES5 van a `errors` y los patrones peligrosos a `warnings`. Cualquiera de los dos deja
 * `valid: false`: el punto es bloquear, no solo advertir.
 */
import { parse, type Node } from 'acorn';
import { es5Errors } from './es5.js';

const MAX_LENGTH = 200_000;
/** Todo lo demás se revisa: el navegador acepta nombres viejos de JavaScript y entidades en el tipo. */
const DATA_TYPE =
  /^(application\/(ld\+)?json|text\/(template|html|x-template|x-handlebars-template|plain)|importmap|speculationrules)$/i;
/** Dentro de estas etiquetas el navegador no lee otras, salvo en SVG o sin JavaScript. */
const RAW_TEXT = /^(style|textarea|title|xmp|iframe|noembed|noframes|noscript)$/;
/** Sin `type` o con uno de JavaScript: lo que GTM compila al publicar. */
const JAVASCRIPT_TYPE = /^((text|application)\/(x-)?(java|ecma)script|text\/(javascript1\.\d|jscript|livescript))?$/i;
const MAX_NESTING = 4;
const HTML_WRITES = new Set(['innerHTML', 'outerHTML']);
const TIMERS = new Set(['setTimeout', 'setInterval']);
const INSECURE_URL = /^\s*(http|data|blob):/i;
const JAVASCRIPT_URL = /^\s*javascript:/i;

interface Tag {
  name: string;
  attributes: Map<string, string>;
}

interface Markup {
  tags: Tag[];
  scripts: Array<{ code: string; isModule: boolean; compiled: boolean; line: number }>;
  problems: string[];
}

/** Las entidades que el navegador resuelve en un atributo y pueden esconder una palabra. */
const decodeEntities = (text: string) =>
  text
    .replace(/&#(x[0-9a-f]+|\d+);?/gi, (_all, code: string) => {
      const point = /^x/i.test(code) ? parseInt(code.slice(1), 16) : Number(code);
      return point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : '';
    })
    .replace(
      /&(colon|sol|tab|newline);/gi,
      (_all, name: string) => ({ colon: ':', sol: '/', tab: '\t', newline: '\n' })[name.toLowerCase()] ?? ''
    );

/** Lee una etiqueta como el navegador: una comilla solo encierra algo después de un `=`. */
function readTag(html: string, start: number): { tag: Tag; end: number } {
  const name = /[^\s/>]+/y;
  name.lastIndex = start + 1;
  const tag: Tag = { name: name.exec(html)![0].toLowerCase(), attributes: new Map() };
  const attribute = /[\s/]*(?:(>)|(=?[^\s/>=]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|(["'][\s\S]*)|([^\s>]*)))?)/y;
  attribute.lastIndex = name.lastIndex;
  while (attribute.lastIndex < html.length) {
    const match = attribute.exec(html);
    if (!match || match[0] === '') break;
    if (match[1]) return { tag, end: attribute.lastIndex };
    const key = match[2]!.toLowerCase();
    if (key && !tag.attributes.has(key))
      tag.attributes.set(key, decodeEntities(match[3] ?? match[4] ?? match[6] ?? ''));
  }
  return { tag, end: html.length };
}

/** Separa etiquetas y código como el navegador: un comentario o un atributo pueden esconder un `<script>`. */
function readMarkup(html: string, depth = 0): Markup {
  const markup: Markup = { tags: [], scripts: [], problems: [] };
  if (depth > MAX_NESTING)
    return { ...markup, problems: ['Error de sintaxis: hay demasiadas etiquetas anidadas para revisarlas.'] };
  for (let i = html.indexOf('<'); i !== -1; i = html.indexOf('<', i)) {
    if (html.startsWith('<!--', i)) {
      // `<!-->` y `--!>` también cierran el comentario.
      const closing = /^-?>/.test(html.slice(i + 4, i + 6)) ? />/g : /--!?>/g;
      closing.lastIndex = i + 4;
      if (!closing.test(html)) break;
      i = closing.lastIndex;
      continue;
    }
    if (!/[a-z]/i.test(html[i + 1] ?? '')) {
      i += 1;
      continue;
    }
    const { tag, end } = readTag(html, i);
    markup.tags.push(tag);
    i = end;
    if (tag.name !== 'script' && !RAW_TEXT.test(tag.name)) continue;
    const closing = new RegExp(`</${tag.name}[\\s/>]`, 'gi');
    closing.lastIndex = end;
    const close = closing.exec(html);
    const content = html.slice(end, close?.index);
    const line = html.slice(0, end).split('\n').length;
    if (tag.name === 'script') {
      const type = (tag.attributes.get('type') ?? '').trim();
      if (!DATA_TYPE.test(type)) {
        const isModule = type.toLowerCase() === 'module';
        // Con `src` el navegador no usa lo de adentro, y GTM no compila la librería.
        markup.scripts.push({
          code: content,
          isModule,
          compiled: !tag.attributes.has('src') && (isModule || JAVASCRIPT_TYPE.test(type)),
          line,
        });
      }
      // Con las dos cosas adentro, el navegador no cierra el script donde parece.
      if (content.includes('<!--') && /<script[\s/>]/i.test(content))
        markup.problems.push('Error de sintaxis: un <script> tiene otro dentro de un comentario.');
      if (!close) markup.problems.push('Error de sintaxis: falta cerrar un <script>.');
    } else {
      const inner = readMarkup(content, depth + 1);
      markup.tags.push(...inner.tags);
      markup.scripts.push(...inner.scripts.map((script) => ({ ...script, line: line + script.line - 1 })));
      markup.problems.push(...inner.problems);
    }
    if (!close) break;
    i = close.index + 1;
  }
  return markup;
}

type AnyNode = Node & Record<string, unknown>;

/** Nombre de `x`, `a.x` o `a['x']`. */
function nameOf(node: AnyNode | undefined): string | null {
  if (node?.type === 'Identifier') return node.name as string;
  if (node?.type !== 'MemberExpression') return null;
  const property = node.property as AnyNode;
  if (!node.computed) return (property.name as string | undefined) ?? null;
  return property.type === 'Literal' && typeof property.value === 'string' ? property.value : null;
}

/** Comienzo de un texto escrito en el código, aunque siga con una variable. */
function leadingText(node: AnyNode | undefined): string {
  if (node?.type === 'Literal') return String(node.value);
  if (node?.type === 'TemplateLiteral') return (node.quasis as Array<{ value: { raw: string } }>)[0]?.value.raw ?? '';
  return node?.type === 'BinaryExpression' ? leadingText(node.left as AnyNode) : '';
}

function isText(node: AnyNode | undefined): boolean {
  if (node?.type === 'TemplateLiteral') return true;
  if (node?.type === 'Literal') return typeof node.value === 'string';
  return (
    node?.type === 'BinaryExpression' &&
    node.operator === '+' &&
    (isText(node.left as AnyNode) || isText(node.right as AnyNode))
  );
}

function dangersOf(node: AnyNode): string[] {
  if (node.type === 'AssignmentExpression') {
    const target = node.left as AnyNode;
    const name = target.type === 'MemberExpression' ? nameOf(target) : null;
    if (name && HTML_WRITES.has(name)) return [`.${name}=`];
    const value = leadingText(node.right as AnyNode);
    if (JAVASCRIPT_URL.test(value) && /^(src|href|action|location)$/.test(nameOf(target) ?? ''))
      return ['javascript: URI'];
    return name === 'src' && INSECURE_URL.test(value) ? ['recurso sin https'] : [];
  }
  if (node.type !== 'CallExpression' && node.type !== 'NewExpression') return [];
  const callee = node.callee as AnyNode;
  const name = nameOf(callee);
  const owner = callee.type === 'MemberExpression' ? nameOf(callee.object as AnyNode) : null;
  const [first, second] = node.arguments as AnyNode[];
  if (name === 'eval') return ['eval('];
  // Sin exigir `new`: Function('…')() ejecuta código igual.
  if (name === 'Function') return ['Function('];
  if (owner === 'document' && (name === 'write' || name === 'writeln')) return ['document.write'];
  if (name === 'insertAdjacentHTML') return ['insertAdjacentHTML('];
  if (name === 'setAttribute') {
    if (/^on/i.test(leadingText(first))) return ['atributo de evento inline (on*=)'];
    if (JAVASCRIPT_URL.test(leadingText(second))) return ['javascript: URI'];
    return leadingText(first).toLowerCase() === 'src' && INSECURE_URL.test(leadingText(second))
      ? ['recurso sin https']
      : [];
  }
  if (name && TIMERS.has(name) && isText(first)) return [`${name} con código en texto`];
  return [];
}

function dangersInCode(root: Node): string[] {
  const found: string[] = [];
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) return value.forEach(visit);
    if (value === null || typeof value !== 'object') return;
    if (typeof (value as AnyNode).type === 'string') found.push(...dangersOf(value as AnyNode));
    Object.values(value).forEach(visit);
  };
  visit(root);
  return found;
}

/** Lo que queda fuera del código: un `<script>` inocuo no puede tapar un `onerror` en otra etiqueta. */
function dangersInMarkup(tags: readonly Tag[]): string[] {
  return tags.flatMap(({ name, attributes }) => {
    const entries = [...attributes];
    return [
      ...(entries.some(([key]) => /^on\w/.test(key)) ? ['atributo de evento inline (on*=)'] : []),
      ...(name === 'script' && INSECURE_URL.test(attributes.get('src') ?? '') ? ['script sin https'] : []),
      ...(entries.some(([, value]) => JAVASCRIPT_URL.test(value.replace(/[\t\n\r]/g, ''))) ? ['javascript: URI'] : []),
      ...(attributes.has('srcdoc') ? ['srcdoc'] : []),
    ];
  });
}

export interface ValidateCustomHtmlResult {
  valid: boolean;
  errors: string[];
  warnings: string[];
}

/** GTM reemplaza cada {{Variable}} por una expresión antes de ejecutar el código. */
const withoutVariables = (source: string) => {
  // Un nombre distinto por cada una: dos variables como claves de un objeto no son una propiedad repetida.
  let count = 0;
  return source.replace(/\{\{[^{}]+\}\}/g, () => `gtmVariable${++count}`);
};

function review(
  scripts: Markup['scripts'],
  dangers: string[],
  errors: string[],
  es5: boolean
): ValidateCustomHtmlResult {
  for (const { code, isModule, compiled, line } of scripts) {
    if (es5 && compiled && isModule)
      errors.push(
        `No es ES5, línea ${line}: \`<script type="module">\`. En ES5, usa \`<script>\` sin \`type\` y sin \`import\`.`
      );
    try {
      // Se lee como JavaScript actual para revisar los peligros aunque después no sea ES5.
      const tree = parse(code, { ecmaVersion: 'latest', sourceType: isModule ? 'module' : 'script' });
      dangers.push(...dangersInCode(tree));
      if (es5 && compiled && !isModule) errors.push(...es5Errors(code, tree, line));
    } catch (error) {
      errors.push(`Error de sintaxis: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  const warnings = [...new Set(dangers)].map((label) => `Patrón potencialmente peligroso detectado: ${label}`);
  return { valid: errors.length === 0 && warnings.length === 0, errors, warnings };
}

const TOO_LONG: ValidateCustomHtmlResult = {
  valid: false,
  errors: ['El código es demasiado largo para revisarlo.'],
  warnings: [],
};

/** `es5: false` es para leer lo ya publicado. Todo lo que se escribe en GTM es ES5. */
export function validateCustomHTML(source: string, { es5 = true } = {}): ValidateCustomHtmlResult {
  if (source.length > MAX_LENGTH) return TOO_LONG;
  const html = withoutVariables(source);
  const { tags, scripts, problems } = readMarkup(html);
  // Sin ningún `<script>` se trata todo como JavaScript a propósito: GTM nunca lo ejecutaría (ver
  // `ensureScriptWrappedHtml` en `mappers.ts`) y así se informa en vez de pasar en silencio.
  const code = tags.some((tag) => tag.name === 'script')
    ? scripts
    : [{ code: html, isModule: false, compiled: true, line: 1 }];
  return review(code, dangersInMarkup(tags), problems, es5);
}

/** Variable de JavaScript personalizado: GTM espera una función sin nombre. */
export function validateCustomJavaScript(source: string): ValidateCustomHtmlResult {
  if (source.length > MAX_LENGTH) return TOO_LONG;
  const code = withoutVariables(source);
  const line = code.slice(0, code.length - code.trimStart().length).split('\n').length;
  return review(
    [{ code: `(${code.trim().replace(/;\s*$/, '')}\n)`, isModule: false, compiled: true, line }],
    [],
    [],
    true
  );
}
