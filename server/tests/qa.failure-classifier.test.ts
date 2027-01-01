/**
 * Tabla de
 * clasificación de fallos y el límite de 3 intentos por item.
 */
import { describe, it, expect } from 'vitest';
import { classifyFailure, MAX_RETRIES_PER_ITEM, retryDelay } from '../src/qa/failure-classifier.js';
import type { QASuiteResult } from '../src/browser/types.js';
import { checkPlatformExpectations } from '../src/tracking/expectations.js';
import type { TrackingHit } from '../src/tracking/types.js';

function result(overrides: Partial<QASuiteResult>): QASuiteResult {
  return {
    itemId: 'item-1',
    sessionId: 'session-1',
    passed: false,
    expectedEvent: 'generate_lead',
    observedDataLayer: [],
    ...overrides,
  };
}

describe('retryDelay', () => {
  it('espera poco por un elemento de la página y más por la red', () => {
    expect([1, 2].map((attempt) => retryDelay('selector_not_found', attempt, 0))).toEqual([2_000, 6_000]);
    expect([1, 2].map((attempt) => retryDelay('page_unreachable', attempt, 0))).toEqual([30_000, 30_000]);
  });

  it('un tag que no disparó no se da por fallido hasta que GTM tuvo un minuto para servir la versión', () => {
    const category = 'misconfigured_trigger_or_dynamic_render';
    expect(retryDelay(category, 1, 4_000)).toBe(5_000);
    expect(retryDelay(category, 2, 12_000)).toBe(48_000);
    expect(retryDelay(category, 2, 300_000)).toBe(15_000);
  });
});

describe('classifyFailure', () => {
  it('si no se puede atribuir el evento, queda para que lo revise la persona y no se reintenta', () => {
    const error =
      'No se puede confirmar quién envió el evento: la página registró con el id "x" una configuración que no coincide (selector).';
    expect(classifyFailure(result({ error }), 1)).toMatchObject({ action: 'in_review', category: 'unattributable' });
  });

  it('si lo envió otro, se reintenta como un trigger que no dispara y después pide revisarlo', () => {
    const error =
      'El evento llegó al dataLayer, pero no lo envió la configuración probada: "x" se registró pero no lo envió.';
    expect(classifyFailure(result({ error }), 1)).toMatchObject({
      action: 'retry',
      category: 'misconfigured_trigger_or_dynamic_render',
    });
    expect(classifyFailure(result({ error }), MAX_RETRIES_PER_ITEM)).toMatchObject({
      action: 'in_review',
      reason: error,
    });
  });

  it('un request abortado o un recurso de Cloudflare en el detalle de la página no es un bloqueo externo', () => {
    const clasificacion = classifyFailure(
      result({
        error:
          'locator.click: Timeout 5000ms exceeded waiting for locator("#cta") Además: 2 request(s) quedaron abortados (https://cdnjs.cloudflare.com/x.js): GET https://cdnjs.cloudflare.com/x.js (net::ERR_ABORTED).',
      }),
      1
    );
    expect(clasificacion.category).toBe('selector_not_found');
    expect(clasificacion.action).not.toBe('needs_review');
  });

  it('reconoce el parámetro "sin valor" del runner como empty_parameter (auditoría)', () => {
    // El runner emite "El evento llegó sin valor en estos parámetros…"; sin este
    // caso, la categoría empty_parameter era inalcanzable y el motivo real se
    // perdía en `unknown`.
    const clasificacion = classifyFailure(
      result({ passed: false, error: 'El evento llegó sin valor en estos parámetros declarados: monto.' }),
      1
    );
    expect(clasificacion.category).toBe('empty_parameter');
  });

  it('devuelve pass si el item pasó, sin importar el intento', () => {
    expect(classifyFailure(result({ passed: true }), 1)).toMatchObject({ action: 'approved', category: null });
    expect(classifyFailure(result({ passed: true, expectedEvent: '' }), 1).reason).toBe(
      'El tag generó el envío esperado a la plataforma.'
    );
  });

  it('aprobado sin consentimiento de cookies, lo dice', () => {
    const sent = (platform: string, gcs: string) =>
      classifyFailure(
        result({
          passed: true,
          expectedEvent: '',
          tracking: {
            hits: [{ platform, request: { url: `https://x.test/collect?gcs=${gcs}`, method: 'POST' } }],
          } as never,
        }),
        1
      ).reason;
    expect(sent('ga4', 'G100')).toMatch(/sin el consentimiento de cookies/);
    expect(sent('google_ads', 'G101')).toMatch(/sin el consentimiento/);
    expect(sent('ga4', 'G101')).not.toMatch(/consentimiento/);
    expect(sent('ga4', 'G111')).not.toMatch(/consentimiento/);
  });

  it('reintenta un selector no encontrado mientras queden intentos', () => {
    const r = result({ error: 'waiting for selector "#btn-demo" failed: timeout' });
    expect(classifyFailure(r, 1)).toMatchObject({ action: 'retry', category: 'selector_not_found' });
    expect(classifyFailure(r, MAX_RETRIES_PER_ITEM - 1)).toMatchObject({
      action: 'retry',
      category: 'selector_not_found',
    });
  });

  it('pasa a needs_review cuando el selector agota los 3 intentos', () => {
    const r = result({ error: 'waiting for selector "#btn-demo" failed: timeout' });
    expect(classifyFailure(r, MAX_RETRIES_PER_ITEM)).toMatchObject({
      action: 'in_review',
      category: 'selector_not_found',
    });
  });

  it('reintenta un timeout de evento antes de agotar intentos, luego needs_review', () => {
    const r = result({ error: 'Timeout 5000ms exceeded while waiting for function to return true (dataLayer)' });
    expect(classifyFailure(r, 1)).toMatchObject({
      action: 'retry',
      category: 'misconfigured_trigger_or_dynamic_render',
    });
    expect(classifyFailure(r, MAX_RETRIES_PER_ITEM)).toMatchObject({
      action: 'in_review',
      category: 'misconfigured_trigger_or_dynamic_render',
    });
  });

  it('si la prueba hizo un envío real no la reintenta, y lo dice', () => {
    const r = result({ error: 'waiting for selector "#btn-demo" failed: timeout', sentToSite: true });
    const { action, category, reason } = classifyFailure(r, 1);
    expect([action, category]).toEqual(['in_review', 'selector_not_found']);
    expect(reason).toMatch(/hizo un envío real al sitio/);
    expect(reason).not.toMatch(/3 intentos/);
  });

  it('aprueba con una sola corrida si repetir haría otro envío, y lo dice', () => {
    const r = result({ passed: true, sentToSite: true, stoppedAfterSending: true });
    expect(classifyFailure(r, 1)).toMatchObject({
      action: 'approved',
      reason: expect.stringMatching(/No se repitió porque la prueba hizo un envío real/),
    });
  });

  it('un píxel llamado sin envío visto se reintenta y después queda para comprobar a mano', () => {
    const unseen = checkPlatformExpectations(
      [{ platform: 'meta', event: 'Lead', mechanism: 'js', params: {} } as TrackingHit],
      [{ platform: 'meta', event: 'Lead' }]
    );
    const r = result({ error: `Contrato por plataforma: ${unseen.join('; ')}` });
    expect(classifyFailure(r, 1)).toMatchObject({ action: 'retry', category: 'send_not_seen' });
    expect(classifyFailure(r, MAX_RETRIES_PER_ITEM)).toMatchObject({
      action: 'in_review',
      category: 'send_not_seen',
      reason: expect.stringMatching(/^Sin comprobar: .*vista previa de GTM/),
    });
    // Con otro problema a la vez, el tag está mal: no se aprueba a mano.
    const mixed = result({ error: `${r.error}; No se vio ningún envío de ga4` });
    expect(classifyFailure(mixed, MAX_RETRIES_PER_ITEM).category).toBe('misconfigured_trigger_or_dynamic_render');
  });

  it('nunca reintenta un parámetro vacío/undefined — va directo a needs_review', () => {
    const r = result({ error: 'El parámetro "monto" llegó undefined' });
    expect(classifyFailure(r, 1)).toMatchObject({ action: 'in_review', category: 'empty_parameter' });
  });

  it.each([
    [
      'unexpected_count',
      'Se esperaban 1 evento(s) "button_click" en el dataLayer y llegaron 2: revisa si el tag dispara de más (duplicados) o de menos.',
    ],
    [
      'unexpected_count',
      'Se esperaban 1 envío(s) y salieron 2: revisa si el tag dispara de más (duplicados) o de menos.',
    ],
    [
      'unexpected_count',
      'Contrato por plataforma: se esperaban 1 envío(s) y salieron 2: revisa si el tag dispara de más o de menos',
    ],
    ['unexpected_count', 'Contrato por plataforma: se esperaban 1 evento(s) "button_click" y llegaron 2'],
    [
      'intermittent',
      'La prueba no dio siempre lo mismo: pasó 1 de 2 veces. Revisa si algo de la página carga a veces o tarda más, y si el elemento es siempre el mismo.',
    ],
    ['wrong_event_name', 'El evento llegó con el nombre "a" y su configuración espera "b".'],
    ['invalid_test', 'La prueba no tiene nada que validar: indica `expectedEvent`.'],
    [
      'emitter_failed',
      'El constructor nunca envió el evento esperado. Revisa el resultado de su tag para ver el detalle.',
    ],
  ])('un fallo propio (%s) dice su causa y no se reintenta: %s', (category, error) => {
    expect(classifyFailure(result({ error }), 1)).toEqual({ action: 'in_review', category, reason: error });
  });

  it('la causa no arrastra el detalle de la página', () => {
    const error = 'Se esperaban 1 envío(s) y salieron 2: revisa si el tag dispara de más (duplicados) o de menos.';
    expect(classifyFailure(result({ error: `${error} Además: errores de JS en la página: x.` }), 1).reason).toBe(error);
  });

  it.each([
    'No se vio ningún envío a facebook.com/tr en 10 segundos: el tag no disparó.',
    'Timeout: el SDK de la página no registró el evento "evt-1" en 5 segundos. Revisa que el tag del evento dispare en esa página.',
  ])('si el tag todavía no disparó, se reintenta y después queda la causa: %s', (error) => {
    expect(classifyFailure(result({ error }), 1)).toEqual({
      action: 'retry',
      category: 'misconfigured_trigger_or_dynamic_render',
      reason: `${error} Se vuelve a intentar.`,
    });
    expect(classifyFailure(result({ error }), MAX_RETRIES_PER_ITEM)).toEqual({
      action: 'in_review',
      category: 'misconfigured_trigger_or_dynamic_render',
      reason: error,
    });
  });

  it('clasifica cualquier otro error como unknown -> needs_review', () => {
    const r = result({ error: 'Network error: ECONNRESET' });
    expect(classifyFailure(r, 1)).toMatchObject({ action: 'in_review', category: 'unknown' });
  });

  it('una página que no abre por otra causa dice cuál y no se puede aprobar a mano', () => {
    const offline = result({ error: 'page.goto: net::ERR_INTERNET_DISCONNECTED at https://sitio.com/' });
    expect(classifyFailure(offline, 1)).toMatchObject({ action: 'retry', category: 'page_unreachable' });
    expect(classifyFailure(offline, MAX_RETRIES_PER_ITEM)).toMatchObject({
      action: 'in_review',
      category: 'page_unreachable',
      reason: expect.stringMatching(/conexión a internet/),
    });
    const expired = result({ error: 'page.goto: net::ERR_CERT_DATE_INVALID at https://sitio.com/' });
    expect(classifyFailure(expired, 1)).toMatchObject({
      action: 'in_review',
      category: 'page_unreachable',
      reason: expect.stringMatching(/certificado/),
    });
  });

  it('un selector con una palabra de bloqueo es un elemento que no se encontró', () => {
    const error = "locator.click: Timeout 5000ms exceeded.\nCall log:\n  - waiting for locator('#captcha')";
    expect(classifyFailure(result({ error }), 1)).toMatchObject({ action: 'retry', category: 'selector_not_found' });
  });

  describe('external_block — bloqueo externo (CAPTCHA/bot), nunca se reintenta', () => {
    const blockedMessages = [
      'Please complete the CAPTCHA to continue',
      'Verify you are human before proceeding',
      'Our systems have detected unusual traffic from your computer network',
      "Access Denied - you don't have permission to access this resource",
      'Checking your browser before accessing the site (Cloudflare)',
      'net::ERR_CONNECTION_REFUSED at https://sitio-cliente.com/',
      'page.goto: Timeout 30000ms exceeded.',
    ];

    it.each(blockedMessages)(
      'detecta "%s" como external_block, va directo a in_review incluso en el primer intento',
      (message) => {
        const r = result({ error: message });
        expect(classifyFailure(r, 1)).toMatchObject({ action: 'in_review', category: 'external_block' });
      }
    );

    it('nunca reintenta un bloqueo externo, ni siquiera en el primer intento (a diferencia de selector_not_found)', () => {
      const r = result({ error: 'captcha challenge detected' });
      const first = classifyFailure(r, 1);
      const second = classifyFailure(r, 2);
      expect(first.action).toBe('in_review');
      expect(second.action).toBe('in_review');
    });

    it('un timeout de waitForDataLayerEvent (no de navegación) sigue clasificando como misconfigured_trigger_or_dynamic_render, no external_block', () => {
      const r = result({ error: 'Timeout 5000ms exceeded while waiting for function to return true (dataLayer)' });
      expect(classifyFailure(r, 1)).toMatchObject({
        action: 'retry',
        category: 'misconfigured_trigger_or_dynamic_render',
      });
    });
  });
});
