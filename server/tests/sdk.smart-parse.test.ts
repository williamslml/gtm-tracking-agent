/* eslint-disable @typescript-eslint/no-explicit-any */
// Los tests de este archivo corren contra el SDK real (JS plano) y manipulan
// globals del navegador (window.tracker, dataLayer) que no tienen tipos.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fileURLToPath } from 'node:url';
import { type Browser } from 'playwright';
import { closeBrowser, defaultLauncher } from '../src/browser/sessions.js';

/**
 * `smartParse` (pieza 1, DESPACHO) — convierte un valor numérico en texto a
 * `number` sin asumir un locale fijo: el separador decimal es el que está más
 * a la derecha, el otro es agrupador de miles.
 *
 * Se prueba a través del SDK real (un click con un parámetro `fixed` por caso)
 * porque la función vive dentro de la IIFE del despacho y no se exporta.
 *
 * Dos detalles del despacho que afectan las expectativas:
 *  - los nombres de parámetro son `cNN` a propósito: `cleanSync` trata como id
 *    cualquier clave que contenga "id", y esas no pasan por `smartParse`;
 *  - un valor que termina en `0` se DESCARTA del payload (`cleanSync` tira
 *    `number === 0`), así que ese caso se afirma por ausencia;
 *  - un string que `smartParse` deja intacto pasa después por `normalizeVal`
 *    (minúsculas, sin diacríticos), así que se compara en minúscula.
 */
const SDK_PATH = fileURLToPath(new URL('../../sdk/tracking-sdk.js', import.meta.url));
const PAGE_PATH = '/sdk-smart-parse';

/** [causística, valor de entrada, valor esperado en el dataLayer] */
const CASOS: Array<[string, string, unknown]> = [
  ['entero', '42', 42],
  ['decimal simple con punto', '12.50', 12.5],
  ['decimal simple con coma (EU)', '12,50', 12.5],
  ['miles US + decimales', '1,234.56', 1234.56],
  ['miles EU + decimales', '1.234,56', 1234.56],
  ['miles US solamente', '1,234', 1234],
  ['miles EU solamente (3 dígitos, ambiguo)', '1.234', 1234],
  ['miles US múltiples + decimales', '1,234,567.89', 1234567.89],
  ['miles EU múltiples + decimales', '1.234.567,89', 1234567.89],
  ['miles múltiples sin decimales', '1.234.567', 1234567],
  ['símbolo de moneda + formato EU', '$1.299,00', 1299],
  ['porcentaje (símbolo no alfabético)', '12.5%', 12.5],
  ['signo negativo (el signo se pierde, comportamiento existente)', '-10.50', 10.5],
  ['espacios alrededor', ' 1.234,56 ', 1234.56],
  ['cero decimal', '0.5', 0.5],
  ['cero decimal EU', '0,5', 0.5],
  ['4 dígitos tras el separador → decimal truncado a 2', '12.3456', 12.34],
  ['3 dígitos tras el separador → miles (no decimal)', '1234567.891', 1234567891],
  ['solo el separador como parte decimal', ',5', 0.5],
  ['separador al final', '5,', 5],
  ['3 dígitos tras la coma → miles', '1,234', 1234],
  // Regresión: el truncado viejo ((100 * num) | 0) rompía estos dos.
  ['sin artefacto de float en el segundo decimal', '1,234,567.89', 1234567.89],
  ['sin desborde de 32 bits (valor grande)', '99999999.99', 99999999.99],
  ['sin desborde de 32 bits (miles mal leídos como tal)', '1234567.891', 1234567891],
];

/** Casos que NO se convierten: se devuelve el string tal cual (normalizado por `normalizeVal`). */
const CASOS_STRING: Array<[string, string, string]> = [
  ['agrupación malformada (no son grupos de 3)', '12,345,6789', '12,345,6789'],
  ['formato irreconocible, no se inventa un número', '1.2.3', '1.2.3'],
  ['cero a la izquierda sin decimal', '007', '007'],
  ['texto sin dígitos', 'hola', 'hola'],
  ['letras mezcladas con dígitos', 'abc123', 'abc123'],
  ['vacío se descarta, no llega al payload', '', ''],
];

/**
 * Moneda: el valor es un NÚMERO, la moneda es del evento (o del tag consumidor)
 * — nunca puede viajar pegada al valor. Se quitan símbolos ($, €, S/., R$, ₲…)
 * y códigos ISO como token completo ("pensionado" no contiene la moneda PEN).
 */
const CASOS_MONEDA: Array<[string, string, unknown]> = [
  ['código ISO adelante', 'USD 17', 17],
  ['símbolo del sol con barra y punto', 'S/.20.50', 20.5],
  ['símbolo del sol con espacio', 'S/ 20,50', 20.5],
  ['código pegado al final', '17USD', 17],
  ['código pegado adelante', 'USD17', 17],
  ['código al final con decimales US', '1,299.00 USD', 1299],
  ['código ISO en minúscula, con espacios', '  1.234,56 eur ', 1234.56],
  ['símbolo $ simple', '$17', 17],
  ['US$ adelante', 'US$1.234,56', 1234.56],
  ['real brasileño', 'R$ 1.234,56', 1234.56],
  ['euro', '€1.234,56', 1234.56],
  ['libra', '£1,234.56', 1234.56],
  ['peso mexicano', 'MX$ 1,234.56', 1234.56],
  ['guaraní, miles sin decimales', '₲ 1.234.567', 1234567],
  ['código PEN entre espacios', 'PEN 1.234,56', 1234.56],
  ['símbolo rodeado de espacios', '  $ 1.299,00  ', 1299],
];

/**
 * Casos límite del despacho (no de `smartParse`): un `0` que llegó como TEXTO
 * se convierte a número y sobrevive (el descarte por cero aplica al número
 * crudo, no al string parseado); un valor que normaliza a vacío sí se cae, y
 * un valor que era SÓLO la moneda también (no hay número que extraer).
 */
const CASOS_LIMITE: Array<[string, string, unknown]> = [
  ['cero como texto: se convierte y sobrevive', '0', 0],
  ['solo espacios: normaliza a vacío y se descarta', '   ', undefined],
  ['solo el código ISO, sin número: se descarta', 'USD', undefined],
  ['solo el símbolo, sin número: se descarta', '$', undefined],
];

describe('SDK - smartParse: conversión numérica sin asumir locale', () => {
  let browser: Browser;

  beforeAll(async () => {
    browser = await defaultLauncher();
  }, 120_000);

  afterAll(async () => {
    if (browser) await closeBrowser(browser);
  }, 120_000);

  async function evaluar(entradas: Array<[string, string]>): Promise<Record<string, unknown>> {
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.route(
      (url) => url.pathname === PAGE_PATH,
      (route) =>
        route.fulfill({
          contentType: 'text/html; charset=utf-8',
          body: '<!doctype html><html><head></head><body><button id="go">Ir</button></body></html>',
        })
    );
    await page.goto(`http://127.0.0.1:51999${PAGE_PATH}`);
    await page.addScriptTag({ path: SDK_PATH });

    const parameters = entradas.map(([nombre, valor]) => ({
      name: nombre,
      paramType: 'event_data',
      source: 'fixed',
      value: valor,
    }));

    await page.evaluate((params) => {
      (window as any).tracker.registerEvent({
        id: 'casos_numericos',
        name: 'Casos Numericos',
        eventType: 'custom',
        trigger: 'click',
        selector: '#go',
        parameters: params,
      });
    }, parameters);
    await page.click('#go');

    const eventData = await page.evaluate(
      () =>
        (window as any).dataLayer
          .filter((entry: any) => entry.event === 'custom.track')
          .map((entry: any) => entry.event_data)[0]
    );
    await context.close();
    return eventData ?? {};
  }

  it('convierte cada formato numérico al valor esperado (EU y US dan lo mismo)', async () => {
    const entradas = CASOS.map(([, valor], i) => [`c${String(i).padStart(2, '0')}`, valor] as [string, string]);
    const eventData = await evaluar(entradas);

    const esperado: Record<string, unknown> = {};
    CASOS.forEach(([, , esperadoValor], i) => {
      esperado[`c${String(i).padStart(2, '0')}`] = esperadoValor;
    });

    expect(eventData).toEqual(esperado);

    // Los dos pares que prueban el punto del cambio: el mismo número escrito
    // en cada convención termina en el mismo valor.
    expect(eventData.c03).toBe(eventData.c04); // 1,234.56 === 1.234,56
    expect(eventData.c07).toBe(eventData.c08); // 1,234,567.89 === 1.234.567,89
    expect(eventData.c01).toBe(eventData.c02); // 12.50 === 12,50
  });

  it('deja intacto lo que no puede interpretar con confianza (nunca inventa un número)', async () => {
    const entradas = CASOS_STRING.filter(([, valor]) => valor !== '').map(
      ([, valor], i) => [`s${String(i).padStart(2, '0')}`, valor] as [string, string]
    );
    const eventData = await evaluar(entradas);

    const esperado: Record<string, string> = {};
    CASOS_STRING.filter(([, valor]) => valor !== '').forEach(([, , esperadoValor], i) => {
      esperado[`s${String(i).padStart(2, '0')}`] = esperadoValor;
    });

    expect(eventData).toEqual(esperado);
  });

  it('casos límite: el cero como texto sobrevive, un valor que normaliza a vacío se descarta', async () => {
    const entradas: Array<[string, string]> = [
      ...CASOS_LIMITE.map(([, valor], i) => [`d${String(i).padStart(2, '0')}`, valor] as [string, string]),
      ['control', '99'],
    ];
    const eventData = await evaluar(entradas);

    // `d00` (string "0" → 0) queda en el payload; `d01` (solo espacios, que
    // `normalizeVal` convierte en "") no tiene clave en el dataLayer.
    expect(eventData).toEqual({ control: 99, d00: 0 });
    expect('d01' in eventData).toBe(false);
  });

  it('saca la moneda del valor (símbolos y códigos ISO, pegados o separados)', async () => {
    const entradas = CASOS_MONEDA.map(([, valor], i) => [`m${String(i).padStart(2, '0')}`, valor] as [string, string]);
    const eventData = await evaluar(entradas);

    const esperado: Record<string, unknown> = {};
    CASOS_MONEDA.forEach(([, , esperadoValor], i) => {
      esperado[`m${String(i).padStart(2, '0')}`] = esperadoValor;
    });

    expect(eventData).toEqual(esperado);
    // Ningún valor del payload contiene letras ni símbolos de moneda.
    for (const valor of Object.values(eventData)) {
      expect(typeof valor).toBe('number');
    }
  });

  it('no confunde un código de moneda con parte de otra palabra', async () => {
    // "PEN" es la moneda de Perú, pero "pensionado" es una palabra: no se toca.
    const eventData = await evaluar([
      ['palabra', 'pensionado'],
      ['palabra_mixta', 'abc123'],
    ]);
    expect(eventData).toEqual({ palabra: 'pensionado', palabra_mixta: 'abc123' });
  });

  it('el caso genuinamente ambiguo (3 dígitos tras un único separador) se resuelve como miles', async () => {
    const eventData = await evaluar([
      ['punto_3', '1.234'],
      ['coma_3', '1,234'],
      ['punto_2', '1.23'],
      ['punto_4', '1.2345'],
    ]);

    // Documentado en `sdk/README.md` → "Límites conocidos": con exactamente 3
    // dígitos se asume agrupador de miles (lo más común en e-commerce). Con 2 o
    // 4+ dígitos se asume decimal.
    expect(eventData).toEqual({ punto_3: 1234, coma_3: 1234, punto_2: 1.23, punto_4: 1.23 });
  });
});
