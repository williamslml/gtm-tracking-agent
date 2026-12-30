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
/** Dentro de un SVG, un `<script>` se carga con `href`. */
const SCRIPT_SOURCES = ['src', 'href', 'xlink:href'];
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

const GLOBALS = [
  ...['window', 'self', 'globalThis', 'top', 'parent', 'frames', 'gtmVariable', 'this'],
  ...['contentWindow', 'defaultView'],
];
const DOCUMENTS = ['document', 'contentDocument', 'ownerDocument'];
const CODE_RUNNERS = new Set(['eval', 'Function', 'execScript']);

/** Los valores que puede dar una expresión: `a || b`, `c ? a : b`, `x = a`. */
function branches(node: AnyNode | undefined): AnyNode[] {
  const value = unwrap(node);
  if (value?.type === 'LogicalExpression')
    return [...branches(child(value, 'left')), ...branches(child(value, 'right'))];
  if (value?.type === 'ConditionalExpression')
    return [...branches(child(value, 'consequent')), ...branches(child(value, 'alternate'))];
  if (value?.type === 'AssignmentExpression' && value.operator === '=') return branches(child(value, 'right'));
  return value ? [value] : [];
}

/** Nombres con los que el código llama al documento, a la ventana y a los temporizadores. */
interface Names {
  documents: ReadonlySet<string>;
  globals: ReadonlySet<string>;
  timers: ReadonlySet<string>;
}
const isOneOf = (names: ReadonlySet<string>, node: AnyNode | undefined) =>
  branches(node).some((item) => names.has(nameOf(item) ?? ''));

/** Señala también las referencias: `var e = eval; e(x)` ejecuta lo mismo que `eval(x)`. */
function codeRunnerDangers(node: AnyNode, parent: AnyNode | null, { globals }: Names): string[] {
  const name = nameOf(node);
  const isMember = node.type === 'MemberExpression';
  const owner = ownerOf(node);
  const isFunctionMaker = nameOf(owner) === 'constructor' || /Function/.test(unwrap(owner)?.type ?? '');
  if (isMember && name === 'constructor' && isFunctionMaker) return ['Function('];
  if (!name || !CODE_RUNNERS.has(name)) return [];
  if (isMember) {
    if (
      owner?.type !== 'ThisExpression' &&
      !isOneOf(globals, owner) &&
      !(parent?.type === 'CallExpression' && parent.callee === node)
    )
      return [];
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

function callDangers(node: AnyNode, { timers }: Names): string[] {
  const { callee, args } = callOf(node);
  const name = nameOf(callee);
  const owner = nameOf(ownerOf(callee));
  if (name === 'constructor' && isText(args[0])) return ['Function('];
  if (name === 'setAttribute' || name === 'setAttributeNS') return attributeDangers(name, args);
  if (name && timers.has(name) && isText(args[0]))
    return [`${TIMERS.has(name) ? name : 'setTimeout'} con código en texto`];
  const goesToUrl = name === 'open' || (owner === 'location' && (name === 'assign' || name === 'replace'));
  if (goesToUrl && isScriptUrl(leadingText(args[0]))) return ['javascript: URI'];
  if (owner === 'Object' && name === 'assign') {
    const keys = args
      .flatMap((arg) => (arg.type === 'ObjectExpression' ? (arg.properties as AnyNode[]) : []))
      .map((property) => (property.computed ? constantText(child(property, 'key')) : keyName(child(property, 'key'))));
    return keys.flatMap((key) => writeLabel(key));
  }
  const key = /^(Reflect|Object)$/.test(owner ?? '') ? constantText(args[1]) : null;
  if (key && CODE_RUNNERS.has(key) && /^(get|getOwnPropertyDescriptor)$/.test(name ?? '')) return [`${key}(`];
  return owner === 'Reflect' && name === 'set' ? writeLabel(key) : [];
}

const keyName = (key: AnyNode | undefined) => (key?.type === 'Identifier' ? (key.name as string) : constantText(key));
const writeLabel = (key: string | null) =>
  key && HTML_WRITES.has(key) ? [`.${key}=`] : key === 'srcdoc' ? ['srcdoc'] : [];

type Assignment = [target: AnyNode | undefined, value: AnyNode | undefined];

/** Todo lo que recibe un valor: variables, propiedades y los parámetros de `(function (d) { … })(document)`. */
function assignmentsOf(root: Node): Assignment[] {
  const found: Assignment[] = [];
  const called = new Set<AnyNode>();
  walk(root, (node) => {
    if (node.type === 'VariableDeclarator' && node.init) found.push([child(node, 'id'), child(node, 'init')]);
    if (node.type === 'AssignmentExpression')
      found.push([child(node, 'left'), node.operator === '=' ? child(node, 'right') : undefined]);
    if (node.type === 'Property') found.push([child(node, 'key'), child(node, 'value')]);
    if (node.type === 'UpdateExpression') found.push([child(node, 'argument'), undefined]);
    if (/^For(In|Of)Statement$/.test(node.type)) {
      const left = child(node, 'left');
      const declared = (left?.declarations as AnyNode[] | undefined)?.[0];
      found.push([declared ? child(declared, 'id') : left, undefined]);
    }
    if (node.type === 'CallExpression') {
      const { callee, args } = callOf(node);
      if (/FunctionExpression$/.test(callee?.type ?? '')) {
        called.add(callee!);
        (callee!.params as AnyNode[]).forEach((param, index) => found.push([param, args[index]]));
      }
    }
    if (/Function/.test(node.type) && !called.has(node))
      (node.params as AnyNode[]).forEach((param) => found.push([param, undefined]));
  });
  return found;
}

/** Otros nombres de lo mismo: `var d = document`, también en cadena y en cualquier orden. */
function withAliases(names: Iterable<string>, assignments: readonly Assignment[]): ReadonlySet<string> {
  const known = new Set(names);
  for (let size = 0, round = 0; size !== known.size && round < 20; round++) {
    size = known.size;
    for (const [target, value] of assignments) {
      const name = nameOf(target);
      if (name && !known.has(name) && isOneOf(known, value)) known.add(name);
    }
  }
  return known;
}

const MAX_TEXT = 10_000;
const TEXT_CALLS = new Set(['fromCharCode', 'atob', 'reverse', 'join', 'concat', 'split', 'replace', 'toLowerCase']);
type Constant = string | number | Constant[] | null;

/** Lo que vale una expresión si el código lo deja a la vista: `['ev', 'al'].join('')`, `atob('…')`. */
function constantOf(node: AnyNode | undefined, variables: ReadonlyMap<string, Constant>): Constant {
  if (node?.type === 'Literal') return typeof node.value === 'number' ? node.value : constantText(node);
  if (node?.type === 'Identifier') return variables.get(node.name as string) ?? null;
  const of = (item: AnyNode | undefined) => constantOf(item, variables);
  if (node?.type === 'ArrayExpression') return (node.elements as AnyNode[]).map(of);
  if (node?.type === 'BinaryExpression' && node.operator === '+') {
    const left = of(child(node, 'left'));
    const right = left === null ? null : of(child(node, 'right'));
    if (typeof left !== 'string' || typeof right !== 'string') return null;
    return left.length + right.length > MAX_TEXT ? null : left + right;
  }
  if (node?.type !== 'CallExpression') return constantText(node);
  const callee = child(node, 'callee');
  const name = nameOf(callee);
  if (!name || !TEXT_CALLS.has(name)) return null;
  const args = (node.arguments as AnyNode[]).map(of);
  if (args.includes(null)) return null;
  if (name === 'fromCharCode') return String.fromCharCode(...args.map(Number));
  if (name === 'atob') return typeof args[0] === 'string' ? Buffer.from(args[0], 'base64').toString('latin1') : null;
  const owner = of(ownerOf(callee));
  const [first, second] = args;
  if (Array.isArray(owner)) {
    if (name === 'reverse') return [...owner].reverse();
    if (name !== 'join' || owner.includes(null)) return null;
    return owner.join(typeof first === 'string' ? first : ',').slice(0, MAX_TEXT);
  }
  if (typeof owner !== 'string') return null;
  if (name === 'concat') return (owner + args.join('')).slice(0, MAX_TEXT);
  if (name === 'split' && typeof first === 'string') return owner.split(first);
  if (name === 'replace' && typeof first === 'string' && typeof second === 'string')
    return owner.replace(first, () => second);
  if (name === 'toLowerCase') return owner.toLowerCase();
  return null;
}

/** Escribe en el árbol los textos que el código arma por partes o guarda en una variable que no cambia. */
function foldTexts(root: Node, assignments: readonly Assignment[]): void {
  const single = new Map<string, AnyNode | undefined>();
  for (const [target, value] of assignments) {
    if (target?.type !== 'Identifier') continue;
    const name = target.name as string;
    single.set(name, single.has(name) ? undefined : value);
  }
  const variables = new Map<string, Constant>();
  // En el orden del código: un texto se arma con los anteriores.
  for (const [name, value] of single) {
    const constant = constantOf(value, variables);
    if (constant !== null) variables.set(name, constant);
  }
  const fold = (node: AnyNode): AnyNode => {
    if (!node || !/^(Identifier|CallExpression|BinaryExpression)$/.test(node.type)) return node;
    const value = constantOf(node, variables);
    return typeof value === 'string' ? ({ ...node, type: 'Literal', value } as AnyNode) : node;
  };
  walk(root, (node) => {
    if (node.type === 'MemberExpression' && node.computed) node.property = fold(node.property as AnyNode);
    if (node.type === 'CallExpression' || node.type === 'NewExpression')
      node.arguments = (node.arguments as AnyNode[]).map(fold);
    if (node.type === 'AssignmentExpression') node.right = fold(node.right as AnyNode);
  });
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
  const assignments = assignmentsOf(root);
  foldTexts(root, assignments);
  const names: Names = {
    documents: withAliases(DOCUMENTS, assignments),
    globals: withAliases(GLOBALS, assignments),
    timers: withAliases(TIMERS, assignments),
  };
  walk(root, (node, parent) => {
    if (node.type === 'AssignmentExpression') found.push(...assignmentDangers(node));
    if (node.type === 'CallExpression' || node.type === 'NewExpression') found.push(...callDangers(node, names));
    if (node.type === 'Identifier' || node.type === 'MemberExpression')
      found.push(...codeRunnerDangers(node, parent, names));
    if (node.type !== 'MemberExpression') return;
    const name = nameOf(node);
    if ((name === 'write' || name === 'writeln') && isOneOf(names.documents, ownerOf(node)))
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
      ...(name === 'script' && SCRIPT_SOURCES.some((key) => isInsecureUrl(attributes.get(key) ?? ''))
        ? ['script sin https']
        : []),
      ...(entries.some(([, value]) => isScriptUrl(value)) || (refresh && isScriptUrl(target))
        ? ['javascript: URI']
        : []),
      ...((framed && isDataUrl(attributes.get(framed) ?? '')) || (refresh && isDataUrl(target))
        ? ['página dentro de una dirección data:']
        : []),
      ...(refresh ? ['redirección con <meta>'] : []),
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
      if (es5 && compiled && !isModule) errors.push(...es5Errors(code, tree, line));
      dangers.push(...dangersInCode(tree));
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
