/**
 * Normalización del parámetro `html` de un tag en `tagConfigToPayload`/
 * `mergeTagPatch` (mappers.ts).
 *
 * GTM inyecta el html de un tag como markup: el JavaScript pelado sin
 * envoltorio queda como nodo de texto inerte y nunca corre (hallazgo real
 * 2026-09-16 contra "Sitio de prueba": el tag de evento guardaba
 * `(function(){ window.tracker.registerEvent({...}) })()` y el evento nunca
 * se registraba). El mapper lo envuelve en `<script>` — normalización de
 * formato, nunca de contenido.
 *
 * Ya NO hay guardia de registro diferido: el tag del SDK instala el buzón de
 * arranque (`window.trackerQueue` + `window.tracker`, ver sdk/README.md) en su
 * trigger de Init, y los tags de evento van en Page View / Dom Ready, que
 * corren después — cuando el tag de evento llama, `registerEvent` ya existe y
 * encola. El EventConfig queda tal cual lo escribió el modelo.
 */
import { describe, it, expect } from 'vitest';

import { tagConfigToPayload, mergeTagPatch, ensureScriptWrappedHtml, TRACKING_SDK_INSTALL_MARKER } from '../src/gtm/mappers.js';

const EVENT_JS = "(function() {\n  window.tracker.registerEvent({ id: 'x' });\n})();";

/** El html normalizado de un tag de evento: envuelto en `<script>`, sin guardia, con el JS original intacto. */
function expectWrappedEventTag(html: string | null | undefined): void {
  expect(html?.startsWith('<script>')).toBe(true);
  expect(html).toContain('window.tracker.registerEvent');
  expect(html).toContain("id: 'x'");
  expect(html?.endsWith('</script>')).toBe(true);
  expect(html).not.toContain('__agentRegisterWhenReady');
}

describe('ensureScriptWrappedHtml', () => {
  it('envuelve JavaScript pelado en un <script>', () => {
    expect(ensureScriptWrappedHtml(EVENT_JS)).toBe(`<script>\n${EVENT_JS}\n</script>`);
  });

  it('no toca un html que ya tiene <script>', () => {
    const html = '<script src="https://sdk.example.com/tracking-sdk.js"></script>';
    expect(ensureScriptWrappedHtml(html)).toBe(html);
  });

  it('reconoce el <script> con atributos', () => {
    const html = '<script type="text/javascript">window.tracker.registerEvent({});</script>';
    expect(ensureScriptWrappedHtml(html)).toBe(html);
  });

  it('deja pasar un html vacío', () => {
    expect(ensureScriptWrappedHtml('')).toBe('');
  });
});

describe('tagConfigToPayload', () => {
  it('envuelve el registro del tag de evento, sin agregarle guardia', () => {
    const payload = tagConfigToPayload({
      name: 'tag',
      type: 'html',
      parameter: [{ type: 'template', key: 'html', value: EVENT_JS }],
      firingTriggerId: ['trg-1'],
    });
    expectWrappedEventTag(payload.parameter?.[0].value);
  });

  it('deja pasar el JS de un tag que no es de evento, sólo lo envuelve', () => {
    const html = 'dataLayer.push({ event: "otro" });';
    const payload = tagConfigToPayload({
      name: 'tag',
      type: 'html',
      parameter: [{ type: 'template', key: 'html', value: html }],
    });
    expect(payload.parameter?.[0].value).toBe(`<script>\n${html}\n</script>`);
  });

  it('no toca el html del tag del SDK (ya es markup, con su marca y su buzón)', () => {
    const html =
      `<!-- [Agent] SDK de Tracking (${TRACKING_SDK_INSTALL_MARKER}) - no editar a mano. -->\n` +
      '<script>!function(){window.trackerQueue=window.trackerQueue||[];window.tracker=window.tracker||{}}();</script>';
    const payload = tagConfigToPayload({
      name: 'sdk',
      type: 'html',
      parameter: [{ type: 'template', key: 'html', value: html }],
    });
    expect(payload.parameter?.[0].value).toBe(html);
  });

  it('no toca parámetros que no son html', () => {
    const payload = tagConfigToPayload({
      name: 'tag',
      type: 'html',
      parameter: [
        { type: 'template', key: 'html', value: EVENT_JS },
        { type: 'boolean', key: 'supportDocumentWrite', value: 'false' },
      ],
    });
    expect(payload.parameter?.[1]).toEqual({ type: 'boolean', key: 'supportDocumentWrite', value: 'false' });
  });

  it('no envuelve un html vacío', () => {
    const payload = tagConfigToPayload({
      name: 'tag',
      type: 'html',
      parameter: [{ type: 'template', key: 'html', value: '   ' }],
    });
    expect(payload.parameter?.[0].value).toBe('   ');
  });
});

describe('mergeTagPatch', () => {
  const current = {
    tagId: 'tag-1',
    name: 'tag',
    type: 'html',
    parameter: [{ type: 'template', key: 'html', value: EVENT_JS }],
    firingTriggerId: ['trg-init'],
  };

  it('envuelve el html cuando el patch reemplaza los parámetros', () => {
    const merged = mergeTagPatch(current, {
      parameter: [{ type: 'template', key: 'html', value: "(function() { window.tracker.registerEvent({ id: 'x' }); })();" }],
    });
    expectWrappedEventTag(merged.parameter?.[0].value);
  });

  it('es idempotente sobre un html ya normalizado', () => {
    const once = mergeTagPatch(current, {
      parameter: [{ type: 'template', key: 'html', value: EVENT_JS }],
    });
    const normalizedParameter = once.parameter as unknown as typeof current.parameter;
    const twice = mergeTagPatch({ ...current, parameter: normalizedParameter }, { parameter: normalizedParameter });
    expect(twice.parameter?.[0].value).toBe(once.parameter?.[0].value);
  });

  it('no toca los parámetros actuales cuando el patch no los incluye', () => {
    const merged = mergeTagPatch(current, { name: 'otro nombre' });
    expect(merged.parameter?.[0].value).toBe(EVENT_JS);
    expect(merged.name).toBe('otro nombre');
  });
});
