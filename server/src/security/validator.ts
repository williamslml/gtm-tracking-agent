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
/** Convierten un texto en HTML de la página. */
const HTML_PARSERS = new Set(['insertAdjacentHTML', 'createContextualFragment', 'setHTMLUnsafe', 'parseHTMLUnsafe']);

/** Como lo lee el navegador: ignora los controles del comienzo y los tabuladores y saltos en cualquier parte. */
// eslint-disable-next-line no-control-regex
const urlText = (value: string) => value.replace(/^[\u0000-\u0020]+|[\t\n\r]/g, '');
const isInsecureUrl = (value: string) => /^(http|data|blob):/i.test(urlText(value));
const isScriptUrl = (value: string) => /^javascript:/i.test(urlText(value));
const isDataUrl = (value: string) => /^data:/i.test(urlText(value));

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

const child = (node: AnyNode | undefined, key: string) => node?.[key] as AnyNode | undefined;

/** Texto fijo, también si está partido: `'ev' + 'al'`. null si depende de algo que no se ve en el código. */
function constantText(node: AnyNode | undefined): string | null {
  if (node?.type === 'Literal') return node.regex ? null : String(node.value);
  if (node?.type === 'TemplateLiteral') {
    const parts = node.quasis as Array<{ value: { cooked: string | null } }>;
    return parts.length === 1 ? parts[0]!.value.cooked : null;
  }
  if (node?.type !== 'BinaryExpression' || node.operator !== '+') return null;
  const left = constantText(child(node, 'left'));
  const right = left === null ? null : constantText(child(node, 'right'));
  return left === null || right === null ? null : left + right;
}

/** Comienzo de un texto escrito en el código, aunque siga con una variable. */
function leadingText(node: AnyNode | undefined): string {
  const whole = constantText(node);
  if (whole !== null) return whole;
  if (node?.type === 'TemplateLiteral')
    return (node.quasis as Array<{ value: { cooked: string | null } }>)[0]?.value.cooked ?? '';
  if (node?.type !== 'BinaryExpression') return '';
  const left = constantText(child(node, 'left'));
  return left === null ? leadingText(child(node, 'left')) : left + leadingText(child(node, 'right'));
}

/** Nombre de `x`, `a.x`, `a['x']` o `a['x' + 'y']`. */
function nameOf(node: AnyNode | undefined): string | null {
  if (node?.type === 'Identifier') return node.name as string;
  if (node?.type !== 'MemberExpression') return null;
  const property = child(node, 'property');
  return node.computed ? constantText(property) : ((property?.name as string | undefined) ?? null);
}

const ownerOf = (node: AnyNode | undefined) => (node?.type === 'MemberExpression' ? child(node, 'object') : undefined);

function isText(node: AnyNode | undefined): boolean {
  if (node?.type === 'TemplateLiteral') return true;
  if (node?.type === 'Literal') return typeof node.value === 'string';
  if (node?.type === 'CallExpression')
    return /^(String|toString|join|concat)$/.test(nameOf(child(node, 'callee')) ?? '');
  return (
    node?.type === 'BinaryExpression' &&
    node.operator === '+' &&
    (isText(child(node, 'left')) || isText(child(node, 'right')))
  );
}

/** `(0, f)` es `f`. */
const unwrap = (node: AnyNode | undefined): AnyNode | undefined =>
  node?.type === 'SequenceExpression' ? unwrap((node.expressions as AnyNode[]).at(-1)) : node;

/** Lo que se llama de verdad, también con `f.call(…)`, `f.apply(…)` o `Reflect.apply(f, …)`. */
function callOf(node: AnyNode): { callee: AnyNode | undefined; args: AnyNode[] } {
  const callee = unwrap(child(node, 'callee'));
  const args = node.arguments as AnyNode[];
  const listed = (list: AnyNode | undefined) => (list?.type === 'ArrayExpression' ? (list.elements as AnyNode[]) : []);
  const name = nameOf(callee);
  const owner = ownerOf(callee);
  if (!owner) return { callee, args };
  if (name === 'apply' && nameOf(owner) === 'Reflect') return { callee: unwrap(args[0]), args: listed(args[2]) };
  if (name === 'call') return { callee: unwrap(owner), args: args.slice(1) };
  if (name === 'apply') return { callee: unwrap(owner), args: listed(args[1]) };
  return { callee, args };
}

const GLOBAL = new Set(['window', 'self', 'globalThis', 'top', 'parent', 'frames', 'gtmVariable', 'this']);
const isGlobal = (node: AnyNode | undefined) => node?.type === 'ThisExpression' || GLOBAL.has(nameOf(node) ?? '');
const DOCUMENTS = new Set(['document', 'contentDocument', 'ownerDocument']);

/** Señala también las referencias: `var e = eval; e(x)` ejecuta lo mismo que `eval(x)`. */
function codeRunnerDangers(node: AnyNode, parent: AnyNode | null): string[] {
  const name = nameOf(node);
  const isMember = node.type === 'MemberExpression';
  if (isMember && name === 'constructor' && nameOf(ownerOf(node)) === 'constructor') return ['Function('];
  if (name !== 'eval' && name !== 'Function' && name !== 'execScript') return [];
  if (isMember) {
    if (!isGlobal(ownerOf(node)) && !(parent?.type === 'CallExpression' && parent.callee === node)) return [];
  } else {
    // `a.eval`, `{ eval: 1 }` y las etiquetas solo comparten el nombre.
    const isOnlyName =
      (parent?.type === 'MemberExpression' && parent.property === node && !parent.computed) ||
      (/^(Property|MethodDefinition|PropertyDefinition)$/.test(parent?.type ?? '') &&
        parent!.key === node &&
        !parent!.computed &&
        parent!.value !== node) ||
      /^(LabeledStatement|BreakStatement|ContinueStatement)$/.test(parent?.type ?? '');
    if (isOnlyName) return [];
  }
  // Preguntar por ella no la ejecuta.
  const isCheck =
    (parent?.type === 'UnaryExpression' && parent.operator === 'typeof') ||
    (parent?.type === 'BinaryExpression' && /^(instanceof|[!=]==?)$/.test(parent.operator as string));
  if (isCheck) return [];
  if (
    name === 'Function' &&
    parent?.type === 'MemberExpression' &&
    parent.object === node &&
    nameOf(parent) === 'prototype'
  )
    return [];
  return [name === 'Function' ? 'Function(' : `${name}(`];
}

/** Nombre y valor de `setAttribute(n, v)` o `setAttributeNS(ns, n, v)`. */
function attributeDangers(name: string | null, args: AnyNode[]): string[] {
  const [key, value] = name === 'setAttributeNS' ? args.slice(1) : args;
  const attribute = leadingText(key).toLowerCase();
  if (attribute.startsWith('on')) return ['atributo de evento inline (on*=)'];
  if (attribute === 'srcdoc') return ['srcdoc'];
  if (isScriptUrl(leadingText(value))) return ['javascript: URI'];
  return attribute === 'src' && isInsecureUrl(leadingText(value)) ? ['recurso sin https'] : [];
}

function assignmentDangers(node: AnyNode): string[] {
  const target = child(node, 'left');
  const isMember = target?.type === 'MemberExpression';
  const name = nameOf(target);
  if (isMember && name && HTML_WRITES.has(name)) return [`.${name}=`];
  if (isMember && name === 'srcdoc') return ['srcdoc'];
  const value = leadingText(child(node, 'right'));
  if (isScriptUrl(value) && /^(src|href|action|formAction|data|location)$/.test(name ?? '')) return ['javascript: URI'];
  return isMember && name === 'src' && isInsecureUrl(value) ? ['recurso sin https'] : [];
}

function callDangers(node: AnyNode): string[] {
  const { callee, args } = callOf(node);
  const name = nameOf(callee);
  const owner = nameOf(ownerOf(callee));
  if (name === 'constructor' && isText(args[0])) return ['Function('];
  if (name === 'setAttribute' || name === 'setAttributeNS') return attributeDangers(name, args);
  if (name && TIMERS.has(name) && isText(args[0])) return [`${name} con código en texto`];
  const goesToUrl = name === 'open' || (owner === 'location' && (name === 'assign' || name === 'replace'));
  if (goesToUrl && isScriptUrl(leadingText(args[0]))) return ['javascript: URI'];
  if (owner === 'Object' && name === 'assign') {
    const keys = args
      .flatMap((arg) => (arg.type === 'ObjectExpression' ? (arg.properties as AnyNode[]) : []))
      .map((property) => (property.computed ? constantText(child(property, 'key')) : keyName(child(property, 'key'))));
    return keys.flatMap((key) => writeLabel(key));
  }
  return owner === 'Reflect' && name === 'set' ? writeLabel(constantText(args[1])) : [];
}

const keyName = (key: AnyNode | undefined) => (key?.type === 'Identifier' ? (key.name as string) : constantText(key));
const writeLabel = (key: string | null) =>
  key && HTML_WRITES.has(key) ? [`.${key}=`] : key === 'srcdoc' ? ['srcdoc'] : [];

/** Otros nombres del documento: `var d = document` y `(function (d) { … })(document)`. */
function documentAliases(root: Node): ReadonlySet<string> {
  const aliases = new Set(DOCUMENTS);
  const note = (target: AnyNode | undefined, value: AnyNode | undefined) => {
    if (target?.type === 'Identifier' && aliases.has(nameOf(value) ?? '')) aliases.add(target.name as string);
  };
  walk(root, (node) => {
    if (node.type === 'VariableDeclarator') note(child(node, 'id'), child(node, 'init'));
    if (node.type === 'AssignmentExpression') note(child(node, 'left'), child(node, 'right'));
    if (node.type !== 'CallExpression') return;
    const { callee, args } = callOf(node);
    if (/FunctionExpression$/.test(callee?.type ?? ''))
      (callee!.params as AnyNode[]).forEach((param, index) => note(param, args[index]));
  });
  return aliases;
}

function walk(root: Node, visit: (node: AnyNode, parent: AnyNode | null) => void): void {
  const step = (value: unknown, parent: AnyNode | null): void => {
    if (Array.isArray(value)) return value.forEach((item) => step(item, parent));
    if (value === null || typeof value !== 'object') return;
    const node = value as AnyNode;
    const isNode = typeof node.type === 'string';
    if (isNode) visit(node, parent);
    Object.values(node).forEach((item) => step(item, isNode ? node : parent));
  };
  step(root, null);
}

function dangersInCode(root: Node): string[] {
  const found: string[] = [];
  const documents = documentAliases(root);
  walk(root, (node, parent) => {
    if (node.type === 'AssignmentExpression') found.push(...assignmentDangers(node));
    if (node.type === 'CallExpression' || node.type === 'NewExpression') found.push(...callDangers(node));
    if (node.type === 'Identifier' || node.type === 'MemberExpression') found.push(...codeRunnerDangers(node, parent));
    if (node.type !== 'MemberExpression') return;
    const name = nameOf(node);
    if ((name === 'write' || name === 'writeln') && documents.has(nameOf(ownerOf(node)) ?? ''))
      found.push('document.write');
    if (name && HTML_PARSERS.has(name)) found.push(`${name}(`);
  });
  return found;
}

/** Lo que queda fuera del código: un `<script>` inocuo no puede tapar un `onerror` en otra etiqueta. */
function dangersInMarkup(tags: readonly Tag[]): string[] {
  return tags.flatMap(({ name, attributes }) => {
    const entries = [...attributes];
    const refresh = (attributes.get('http-equiv') ?? '').trim().toLowerCase() === 'refresh';
    const target = /url\s*=\s*["']?([\s\S]*)/i.exec(attributes.get('content') ?? '')?.[1] ?? '';
    const framed = { iframe: 'src', frame: 'src', embed: 'src', object: 'data' }[name];
    return [
      ...(entries.some(([key]) => /^on\w/.test(key)) ? ['atributo de evento inline (on*=)'] : []),
      ...(name === 'script' && isInsecureUrl(attributes.get('src') ?? '') ? ['script sin https'] : []),
      ...(entries.some(([, value]) => isScriptUrl(value)) || (refresh && isScriptUrl(target))
        ? ['javascript: URI']
        : []),
      ...((framed && isDataUrl(attributes.get(framed) ?? '')) || (refresh && isDataUrl(target))
        ? ['página dentro de una dirección data:']
        : []),
      ...(name === 'base' && attributes.has('href') ? ['<base href>'] : []),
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
