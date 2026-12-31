/**
 * GTM solo publica ES5. Esto busca lo que sobra en un código y dice en palabras cómo escribirlo. Las reglas
 * son las del modo estricto, sin agregar "use strict" a lo que se guarda.
 */
import { parse, type Node } from 'acorn';

type AnyNode = Node & Record<string, unknown>;

interface Problem {
  line: number;
  what: string;
  how: string;
}

const USE_VAR = 'usa `var`';
const OPERATOR_ASSIGNMENTS: Record<string, [string, string]> = {
  '**=': ['el operador `**=`', 'usa `a = Math.pow(a, b)`'],
  '||=': ['el operador `||=`', 'escribe `a = a || b`'],
  '&&=': ['el operador `&&=`', 'escribe `a = a && b`'],
  '??=': ['el operador `??=`', 'escribe `if (a == null) { a = b; }`'],
};

/** Coma después del último argumento o parámetro, ignorando comentarios. */
const hasTrailingComma = (between: string) => /^[\s)]*,/.test(between.replace(/\/\*[\s\S]*?\*\/|\/\/.*/g, ''));

function literalProblem(node: AnyNode, raw: string): [string, string] | null {
  if (node.regex) {
    const { pattern, flags } = node.regex as { pattern: string; flags: string };
    return /[^gim]/.test(flags) || /\(\?<|\\[pP]\{|\\k</.test(pattern)
      ? [
          'una expresión regular con opciones nuevas',
          'usa solo las opciones `g`, `i` y `m`, sin grupos con nombre ni `(?<`',
        ]
      : null;
  }
  if (typeof node.value === 'string') {
    return /(^|[^\\])(\\\\)*\\u\{/.test(raw) ? ['el escape `\\u{…}`', 'usa `\\uXXXX`'] : null;
  }
  const isNumber = typeof node.value === 'number' || typeof node.value === 'bigint';
  return isNumber && (/^0[bo]/i.test(raw) || raw.includes('_') || /n$/.test(raw))
    ? ['un número escrito con formato nuevo (`0b`, `0o`, `_` o `n`)', 'escríbelo en decimal']
    : null;
}

/** Qué tiene de ES2015 o posterior este nodo. */
function newSyntax(
  node: AnyNode,
  parent: AnyNode | null,
  grandparent: AnyNode | null,
  source: string
): Array<[string, string]> {
  const found: Array<[string, string]> = [];
  const add = (what: string, how: string) => found.push([what, how]);
  const isFunction = /Function(Declaration|Expression)$/.test(node.type);
  if (node.type === 'VariableDeclaration' && node.kind !== 'var') add(`\`${String(node.kind)}\``, USE_VAR);
  if (node.type === 'ArrowFunctionExpression') add('la función flecha `=>`', 'usa `function (x) { return x; }`');
  if (node.type === 'TemplateLiteral')
    add('el texto con comillas invertidas', 'usa comillas simples y une las partes con `+`');
  if (node.type === 'ClassDeclaration' || node.type === 'ClassExpression')
    add('`class`', 'usa una función y su `prototype`');
  if (node.type === 'ForOfStatement') add('`for...of`', 'usa un `for` con índice');
  if (node.type === 'SpreadElement')
    add('el operador `...`', 'usa `concat` o `apply`, o copia las propiedades con un `for`');
  if (node.type === 'RestElement') add('el operador `...`', 'lee los datos de `arguments`');
  if (node.type === 'ObjectPattern' || node.type === 'ArrayPattern')
    add('la desestructuración', 'asigna cada dato a su propia variable');
  if (node.type === 'AssignmentPattern') add('un parámetro con valor por defecto', 'asígnalo dentro de la función');
  if (node.type === 'ChainExpression') add('el operador `?.`', 'comprueba con `&&`, como `a && a.b`');
  if (node.type === 'LogicalExpression' && node.operator === '??') add('el operador `??`', 'usa `a != null ? a : b`');
  if (node.type === 'BinaryExpression' && node.operator === '**') add('el operador `**`', 'usa `Math.pow(a, b)`');
  if (node.type === 'AssignmentExpression' && OPERATOR_ASSIGNMENTS[String(node.operator)])
    add(...OPERATOR_ASSIGNMENTS[String(node.operator)]!);
  if (node.type === 'CatchClause' && !node.param) add('`catch` sin variable', 'escribe `catch (error)`');
  if (node.type === 'ImportExpression') add('`import`', "carga el archivo con `document.createElement('script')`");
  if (node.type === 'MetaProperty') add('`new.target`', 'comprueba con `this instanceof`');
  if (node.type === 'Literal') {
    const literal = literalProblem(node, source.slice(node.start, node.end));
    if (literal) add(...literal);
  }
  if (node.type === 'Property' && node.kind === 'init' && parent?.type === 'ObjectExpression') {
    if (node.shorthand) add('la propiedad abreviada `{ a }`', 'escribe `{ a: a }`');
    else if (node.method) add('el método abreviado `{ f() {} }`', 'escribe `{ f: function () {} }`');
  }
  if (node.computed && node.type === 'Property')
    add('la clave calculada `{ [clave]: valor }`', 'crea el objeto y asigna `objeto[clave] = valor`');
  if (node.async) add('`async` y `await`', 'usa una función con `.then()`');
  if (node.generator) add('un generador `function*`', 'devuelve una lista armada con un bucle');
  const isBodyLevel =
    parent?.type === 'Program' ||
    (parent?.type === 'BlockStatement' && /Function(Declaration|Expression)$/.test(grandparent?.type ?? ''));
  if (node.type === 'FunctionDeclaration' && !isBodyLevel)
    add('una función declarada dentro de un bloque', 'escribe `var g = function () {};`');
  const last = isFunction
    ? (node.params as AnyNode[]).at(-1)
    : node.type === 'CallExpression' || node.type === 'NewExpression'
      ? (node.arguments as AnyNode[]).at(-1)
      : undefined;
  if (last && hasTrailingComma(source.slice(last.end, isFunction ? (node.body as AnyNode).start : node.end)))
    add('la coma final en una lista de parámetros', 'quita esa coma');
  return found;
}

/** La primera aparición de cada construcción nueva, en orden de línea. */
function findNewSyntax(root: Node, source: string, lineOf: (position: number) => number): Problem[] {
  const found = new Map<string, Problem & { start: number }>();
  const visit = (value: unknown, parent: AnyNode | null, grandparent: AnyNode | null): void => {
    if (Array.isArray(value)) return value.forEach((item) => visit(item, parent, grandparent));
    if (value === null || typeof value !== 'object') return;
    const node = value as AnyNode;
    const isNode = typeof node.type === 'string';
    if (isNode) {
      for (const [what, how] of newSyntax(node, parent, grandparent, source)) {
        const previous = found.get(what);
        if (!previous || node.start < previous.start)
          found.set(what, { what, how, start: node.start, line: lineOf(node.start) });
      }
    }
    Object.values(node).forEach((child) => visit(child, isNode ? node : parent, isNode ? parent : grandparent));
  };
  visit(root, null, null);
  return [...found.values()].sort((a, b) => a.start - b.start);
}

/** Lo que el modo estricto de ES5 no admite, según el mensaje de acorn. */
const STRICT_ERRORS: Array<[RegExp, (match: string) => [string, string]]> = [
  [/'with' in strict mode/, () => ['`with`', 'escribe el nombre del objeto delante de cada propiedad']],
  [/^Invalid number/, () => ['un número que empieza con cero', 'escríbelo sin el cero']],
  [/Octal literal/, () => ['un escape octal dentro de un texto', 'usa `\\x` o `\\u`']],
  [/Deleting local variable/, () => ['`delete` sobre una variable', 'asígnale `undefined`']],
  [/(?:Binding|Assigning to) (eval|arguments)/, (name) => [`usar \`${name}\` como variable`, 'usa otro nombre']],
  [/Argument name clash/, () => ['un parámetro repetido', 'da a cada uno un nombre distinto']],
  [/Redefinition of property/, () => ['una propiedad repetida en un objeto', 'déjala una sola vez']],
  [
    /The keyword '(\w+)' is reserved/,
    (name) => [`usar \`${name}\`, que es una palabra reservada`, 'usa otro nombre, y `var` para declarar'],
  ],
];

const describe = ({ line, what, how }: Problem) => `No es ES5, línea ${line}: ${what}. En ES5, ${how}.`;

/**
 * `modern` es el mismo código ya leído como JavaScript actual. `firstLine` es la línea donde empieza, para que
 * el mensaje apunte al lugar que ve la persona.
 */
export function es5Errors(source: string, modern: Node, firstLine: number): string[] {
  const lineOf = (position: number) => firstLine + source.slice(0, position).split('\n').length - 1;
  const found = findNewSyntax(modern, source, lineOf);
  if (found.length > 0) return found.map(describe);
  try {
    // En la misma línea para no correr los números.
    parse(`"use strict";${source}`, { ecmaVersion: 5, sourceType: 'script' });
    return [];
  } catch (error) {
    const { message, loc } = error as Error & { loc: { line: number } };
    const line = firstLine + loc.line - 1;
    for (const [pattern, explain] of STRICT_ERRORS) {
      const match = pattern.exec(message);
      if (match) {
        const [what, how] = explain(match[1] ?? '');
        return [describe({ line, what, how })];
      }
    }
    return [
      `No es ES5, línea ${line}: hay una construcción que ES5 no admite (${message.replace(/\s*\(\d+:\d+\)$/, '')}).`,
    ];
  }
}
