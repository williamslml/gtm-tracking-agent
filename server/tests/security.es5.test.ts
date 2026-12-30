/** Todo JavaScript que se escribe en GTM es ES5 en modo estricto, o GTM no deja publicarlo. */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { buildTrackingSdkTagHtml } from '../src/gtm/tracking-sdk-install.js';
import { validateCustomHTML, validateCustomJavaScript } from '../src/security/validator.js';

const script = (code: string) => `<script>\n${code}\n</script>`;

describe('ES5 estricto', () => {
  it.each([
    ['const a = 1;', '`const`', '`var`'],
    ['let a = 1;', '`let`', '`var`'],
    ['var f = () => 1;', 'función flecha', 'function'],
    ['var a = `hola`;', 'comillas invertidas', '`+`'],
    ['class A {}', '`class`', 'prototype'],
    ['for (var x of lista) {}', '`for...of`', 'índice'],
    ['f(...lista);', '`...`', '`apply`'],
    ['function f(...resto) {}', '`...`', '`arguments`'],
    ['var {a} = o;', 'desestructur', 'su propia variable'],
    ['function f(a = 1) {}', 'valor por defecto', 'dentro de la función'],
    ['var o = {a};', 'propiedad abreviada', '{ a: a }'],
    ['var o = {f() {}};', 'método abreviado', 'f: function'],
    ['var o = {[k]: 1};', 'clave calculada', 'objeto[clave]'],
    ['async function f() {}', '`async`', '`.then()`'],
    ['function* f() {}', 'generador', 'bucle'],
    ['var a = o?.b;', '`?.`', '`&&`'],
    ['var a = b ?? 1;', '`??`', '!= null'],
    ['var a = 2 ** 3;', '`**`', 'Math.pow'],
    ['a ||= 1;', '`||=`', 'a = a || '],
    ['try { f(); } catch { }', '`catch` sin variable', 'catch (error)'],
    ['f(a, b,);', 'coma final', 'quita'],
    ['var a = 0b11;', 'número', 'decimal'],
    ['var a = 1_000;', 'número', 'decimal'],
    ['var a = 10n;', 'número', 'decimal'],
    ['var a = /x/u;', 'expresión regular', '`g`, `i`'],
    ['var a = /(?<n>x)/;', 'expresión regular', '`g`, `i`'],
    ['var a = "\\u{41}";', '`\\u{', '\\uXXXX'],
    ['import("https://x.test/a.js");', '`import`', 'createElement'],
    ['if (a) { function g() {} }', 'dentro de un bloque', 'var g = function'],
    ['with (o) { a(); }', '`with`', 'nombre del objeto'],
    ['var a = 010;', 'cero', 'sin el cero'],
    ['var a = "\\07";', 'octal', '\\x'],
    ['var a; delete a;', '`delete`', 'undefined'],
    ['var eval = 1;', '`eval`', 'otro nombre'],
    ['function f(a, a) {}', 'repetido', 'nombre distinto'],
    ['var o = {a: 1, a: 2};', 'repetid', 'una sola vez'],
    ['var interface = 1;', '`interface`', 'otro nombre'],
  ])('rechaza %s y dice cómo escribirlo', (code, what, how) => {
    const result = validateCustomHTML(script(`var x = 1;\n${code}`));
    expect(result.valid).toBe(false);
    const message = result.errors.join('\n');
    expect(message).toContain('línea 3');
    expect(message).toContain(what);
    expect(message).toContain(how);
  });

  it.each([
    'var a = {{Click URL}}; var o = { "{{Page Path}}": {{Event}}, "{{Page URL}}": 2 };',
    '<script>var a = [1, 2,]; var o = { a: 1, class: 2, }; a.default = o.class;</script>',
    '<script><!--\n(function () {\n  "use strict";\n  if (!{{Debug Mode}}) { return; }\n})();\n//--></script>',
    '<script type="text/javascript">try { f(); } catch (e) {}</script><script type="application/ld+json">{"a": 1}</script>',
  ])('acepta %s', (html) => expect(validateCustomHTML(html)).toEqual({ valid: true, errors: [], warnings: [] }));

  it('rechaza el código de un <script type="module">', () => {
    const result = validateCustomHTML('<p></p>\n<script type="module">var a = 1;</script>');
    expect(result.errors.join()).toMatch(/línea 2.*type="module"/);
  });

  it.each([
    '<script src="https://x.test/a.js"></script>',
    '<script type="module" src="https://x.test/a.js"></script>',
    '<script src="https://x.test/a.js">const ignorado = 1;</script>',
    '<script type="text/gtmscript">const a = 1;</script>',
    '<script type="application/ld+json">{"a": 1}</script>',
    '<script type="text/template"><b>`x`</b></script>',
  ])('no exige ES5 a lo que GTM no compila: %s', (html) =>
    expect(validateCustomHTML(html)).toEqual({ valid: true, errors: [], warnings: [] })
  );

  it.each(['text/javascript', ' Application/JavaScript ', 'text/javascript1.5'])(
    'sí lo exige con type="%s"',
    (type) => {
      expect(validateCustomHTML(`<script type="${type}">const a = 1;</script>`).errors.join()).toContain('`const`');
    }
  );

  it('nombra cada construcción distinta con su línea, también en el segundo script', () => {
    const message = validateCustomHTML(
      '<script>var a = 1;</script>\n<script>\nconst b = 2;\nconst c = 3;\nvar f = () => 1;\n</script>'
    ).errors.join('\n');
    expect(message).toMatch(/línea 3.*`const`/);
    expect(message).not.toContain('línea 4');
    expect(message).toMatch(/línea 5.*flecha/);
  });

  it('sigue avisando lo peligroso aunque el código no sea ES5', () => {
    expect(validateCustomHTML('<script>const a = eval("1");</script>').warnings.join()).toContain('eval(');
  });

  it('la auditoría puede leer código publicado moderno', () => {
    expect(validateCustomHTML('<script>const a = 1;</script>', { es5: false }).valid).toBe(true);
  });

  it('las variables de JavaScript personalizado son ES5 y admiten return', () => {
    expect(
      validateCustomJavaScript('function () {\n  "use strict";\n  return {{Page URL}}.split("?")[0];\n}').valid
    ).toBe(true);
    expect(validateCustomJavaScript('\n\nfunction () {\n  const a = 1;\n  return a;\n}').errors.join()).toMatch(
      /línea 4.*`const`/
    );
    expect(validateCustomJavaScript('() => 1').errors.join()).toContain('flecha');
  });

  it('el tag del SDK que genera el plugin es ES5 estricto', () => {
    expect(
      validateCustomHTML(
        buildTrackingSdkTagHtml({ url: 'https://cdn.jsdelivr.net/gh/a/b@c/sdk.js', integrity: 'sha384-x' })
      )
    ).toEqual({ valid: true, errors: [], warnings: [] });
  });

  it.each(['event-config', 'events', 'signals'])('los ejemplos de %s.md son ES5', (name) => {
    const text = readFileSync(
      new URL(`../../plugin/skills/tracking/references/${name}.md`, import.meta.url),
      'utf8'
    ).replace(/\r\n/g, '\n');
    const blocks = [...text.matchAll(/^( *)```(js|javascript|html)\n([\s\S]*?)^\1```/gm)];
    expect(blocks.length).toBeGreaterThan(0);
    for (const [, , language, code = ''] of blocks) {
      // Varios objetos de ejemplo en un bloque forman una lista.
      const source =
        language === 'html'
          ? code
          : /^\s*\{/.test(code)
            ? script(`var ejemplo = [${code.replace(/\}\n\n\{/g, '},\n\n{')}];`)
            : script(code);
      expect(validateCustomHTML(source).errors, code).toEqual([]);
    }
  });
});
