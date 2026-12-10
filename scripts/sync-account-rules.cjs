#!/usr/bin/env node
/**
 * Copia las reglas de correo (`shared/account-rules/`) a cada app que las usa.
 * Cada app se despliega o empaqueta por separado (el Worker del espacio se copia
 * solo, el escritorio se empaqueta con su carpeta), por eso llevan su propia copia.
 *
 *   node scripts/sync-account-rules.cjs          escribe las copias
 *   node scripts/sync-account-rules.cjs --check  falla si alguna difiere
 */
const { readFileSync, writeFileSync, mkdirSync } = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const SOURCE = path.join('shared', 'account-rules');
/** Copias idénticas byte a byte (ESM con sus tipos). */
const ESM_TARGETS = [
  path.join('apps', 'cloudflare', 'src', 'shared'),
  path.join('apps', 'directory', 'src', 'shared'),
  path.join('apps', 'frontend', 'lib', 'shared'),
];
/** El proceso principal de escritorio usa CommonJS: misma lógica, distinta forma de exportar. */
const CJS_TARGET = path.join('apps', 'desktop', 'src', 'shared', 'email-rules.cjs');

/** Convierte el módulo ESM en CommonJS: solo cambia `export` por `module.exports`. */
function toCommonJs(source) {
  const names = [];
  const body = source.replace(/^export (const|function) ([A-Za-z_$][\w$]*)/gm, (_match, kind, name) => {
    names.push(name);
    return `${kind} ${name}`;
  });
  if (/^export\b/m.test(body)) throw new Error('El módulo de reglas solo puede exportar `const` y `function`.');
  // Mismo fin de línea que la fuente: git puede convertirlos al copiar el repositorio.
  const eol = source.includes('\r\n') ? '\r\n' : '\n';
  return `${body}${eol}module.exports = { ${names.join(', ')} };${eol}`;
}

/** Contenido que debe tener cada copia, por ruta relativa a la raíz. */
function expectedFiles(root = ROOT) {
  const js = readFileSync(path.join(root, SOURCE, 'email-rules.js'), 'utf8');
  const types = readFileSync(path.join(root, SOURCE, 'email-rules.d.ts'), 'utf8');
  const files = new Map();
  for (const target of ESM_TARGETS) {
    files.set(path.join(target, 'email-rules.js'), js);
    files.set(path.join(target, 'email-rules.d.ts'), types);
  }
  files.set(CJS_TARGET, toCommonJs(js));
  return files;
}

function main() {
  const check = process.argv.includes('--check');
  const stale = [];
  for (const [relative, content] of expectedFiles()) {
    const file = path.join(ROOT, relative);
    let current = null;
    try { current = readFileSync(file, 'utf8'); } catch { /* Falta la copia. */ }
    if (current === content) continue;
    if (check) { stale.push(relative); continue; }
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, content, 'utf8');
    console.log(`actualizado ${relative}`);
  }
  if (stale.length) {
    console.error(`Copias desactualizadas (ejecuta npm run sync:account-rules):\n${stale.join('\n')}`);
    process.exit(1);
  }
}

if (require.main === module) main();

module.exports = { expectedFiles, toCommonJs, ESM_TARGETS, CJS_TARGET };
