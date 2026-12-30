/** Lectura de elementos y selectores en un navegador real, sin red. */
import type { Browser, Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeBrowser, defaultLauncher } from '../src/browser/sessions.js';
import { COLLECT_ELEMENTS, describeElementsSource, type CollectedPage } from '../src/browser/element-collector.js';
import { getFinderInjectionSource } from '../src/browser/finder-injection.js';
import type { ElementDescription } from '../src/browser/types.js';

let browser: Browser;
let page: Page;
beforeAll(async () => {
  browser = await defaultLauncher();
  page = await browser.newPage();
}, 120_000);
afterAll(async () => closeBrowser(browser));

async function read(html: string) {
  await page.setContent(html);
  const collected = (await page.evaluate(COLLECT_ELEMENTS)) as CollectedPage;
  await page.evaluate(getFinderInjectionSource());
  const described = (await page.evaluate(
    describeElementsSource(collected.elements.map((element) => element.index))
  )) as ElementDescription[];
  return collected.elements.map((element, index) => ({ ...element, ...described[index]! }));
}

describe('lectura de la página', () => {
  it('nombra cada elemento como lo ve la persona', async () => {
    const elements = await read(`
      <label for="c">Correo</label><input id="c" type="email">
      <input placeholder="Buscar" role="combobox"><input type="submit" value="Entrar"><input type="hidden" name="token">
      <select aria-label="País"><option>Perú</option></select>
      <label><input type="checkbox"> Acepto</label>
      <form><h2>Contacto</h2><textarea title="Mensaje"></textarea></form>
      <a data-id="1" onclick="x()">Agregar</a><button aria-label="Cerrar"><svg width="9" height="9"></svg></button><button style="display:none">Oculto</button>`);
    expect(elements.map(({ kind, visibleText }) => `${kind}:${visibleText}`)).toEqual([
      'field:Correo',
      'field:Buscar',
      'button:Entrar',
      'select:País',
      'checkbox:Acepto',
      'form:Contacto',
      'field:Mensaje',
      'link:Agregar',
      'button:Cerrar',
    ]);
  });

  it('un botón dentro de un enlace con el mismo texto es un solo elemento', async () => {
    expect(await read('<a href="/x"><button>Comprar</button></a>')).toHaveLength(1);
  });

  it.each([
    ['un ID estable', '<button id="pagar" class="btn">Pagar</button>', '#pagar'],
    [
      'un ID generado no sirve',
      '<main><button id="radix-:r1:" name="pagar">Pagar</button></main>',
      'button[name="pagar"]',
    ],
    ['un atributo propio', '<button data-testid="pagar" data-state="open">Pagar</button>', '[data-testid="pagar"]'],
    [
      'el destino del enlace',
      '<a class="flex border" href="/plan">Plan</a><a class="flex" href="/otro">Otro</a>',
      'a[href="/plan"]',
    ],
    [
      'el mismo enlace en dos zonas',
      '<header><a href="/plan">Plan</a></header><footer><a href="/plan">Plan</a></footer>',
      'header a[href="/plan"]',
    ],
    [
      'una dirección con sesión no sirve',
      '<p id="caja"><a href="r.htm;jsessionid=58A973ED00565FFE">Registro</a></p>',
      '#caja a',
    ],
  ])('selector: %s', async (_name, html, expected) => {
    expect((await read(html))[0]!.selector).toBe(expected);
  });

  it('un atributo con dos puntos o punto, o un valor de varias líneas, no rompe la lectura', async () => {
    const elements = await read(
      '<div data-x.y="1"><button data-on:click="abrir">Abrir</button></div><button title="Una&#10;Dos">Ver</button><button title="Una&#10;Dos">Ver</button>'
    );
    expect(elements).toHaveLength(3);
    for (const { selector } of elements) expect(await page.locator(selector).count()).toBe(1);
  });

  it('todos los selectores señalan un solo elemento', async () => {
    const elements = await read(
      '<ul>' + '<li><div><a href="#">Ver</a><button>Agregar</button></div></li>'.repeat(4) + '</ul>'
    );
    for (const { selector } of elements) expect(await page.locator(selector).count()).toBe(1);
    expect(new Set(elements.map(({ selector }) => selector)).size).toBe(8);
  });

  it('componentes: usa nombres con sentido y descarta los de diseño y los generados', async () => {
    const card =
      '<div class="flex jCsgpZ product-card"><a class="btn" href="#">Zapatilla</a><button class="btn btn-primary add-to-cart">Agregar</button></div>';
    const button = (await read(card.repeat(3))).find(({ kind }) => kind === 'button')!;
    expect(button.components).toEqual([
      { name: 'add-to-cart', selector: 'button.add-to-cart', instances: 3 },
      { name: 'product-card', selector: '.product-card button', instances: 3 },
    ]);
  });

  it('dentro de un componente web avisa que el selector toma el componente entero', async () => {
    const elements = await read(`<mi-tienda></mi-tienda><mi-boton></mi-boton><script>
      document.querySelector('mi-tienda').attachShadow({mode:'open'}).innerHTML='<button>Uno</button><button>Dos</button>';
      document.querySelector('mi-boton').attachShadow({mode:'open'}).innerHTML='<button>Solo</button>';</script>`);
    expect(
      elements.map(({ visibleText, isInsideSharedHost, selector }) => [visibleText, isInsideSharedHost, selector])
    ).toEqual([
      ['Uno', true, 'mi-tienda'],
      ['Dos', true, 'mi-tienda'],
      ['Solo', false, 'mi-boton'],
    ]);
    expect(elements[0]!.section?.description).toContain('componente entero');
  });
});
