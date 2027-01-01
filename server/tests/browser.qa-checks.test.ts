/** Comprobaciones sobre lo observado: cuántos envíos salieron y con qué datos. */
import { describe, expect, it } from 'vitest';
import type { QaSuiteItem } from '../src/browser/types.js';
import {
  countHits,
  describePayloadProblem,
  expectedFromAction,
  waitForNetworkMatch,
} from '../src/browser/qa-checks.js';

const call = (url: string, body?: string) => ({ url, method: body ? 'POST' : 'GET', timestamp: 0, body });
const GA4 = 'https://www.google-analytics.com/g/collect?v=2&tid=G-1';

describe('cuántos envíos salieron', () => {
  it('un envío cuenta una vez aunque el fragmento esté en la dirección y en el cuerpo, codificado o no', () => {
    expect(countHits([call(`${GA4}&en=lead`, 'ep.boton=en=lead')], ['en=lead'])).toBe(1);
    expect(countHits([call(`${GA4}&ep.option=comenzar%20a%20estudiar`)], ['ep.option=comenzar a estudiar'])).toBe(1);
  });

  it('cada línea de un lote de GA4 es un envío y comparte la dirección', () => {
    const batch = call(GA4, 'en=lead&ep.plan=a\r\nen=lead&ep.plan=b\r\nen=scroll');
    expect(countHits([batch], ['tid=G-1', 'en=lead'])).toBe(2);
    expect(countHits([batch], ['ep.plan=a', 'ep.plan=b'], 'some')).toBe(2);
    expect(countHits([batch], ['ep.plan=a', 'ep.plan=b'])).toBe(0);
  });

  it('un JSON o un formulario de varias líneas es un solo envío', () => {
    expect(
      countHits([call('https://analytics.tiktok.com/api/v2/pixel', '{\n"event":"Lead",\n"a":1}')], ['tiktok'])
    ).toBe(1);
    const form = '--x\r\nContent-Disposition: form-data; name="ev"\r\n\r\nLead\r\n--x--';
    expect(countHits([call('https://www.facebook.com/tr/', form)], ['facebook.com/tr'])).toBe(1);
  });

  it('la librería de una plataforma no es un envío; el script de otra herramienta sí cuenta', () => {
    const script = (url: string) => ({ ...call(url), resourceType: 'script' });
    const library = script('https://connect.facebook.net/en_US/fbevents.js');
    expect(countHits([library], ['connect.facebook.net'])).toBe(0);
    expect(
      countHits([script('https://bat.bing.com/bat.js'), call('https://bat.bing.com/action/0?ti=1')], ['bat.bing.com'])
    ).toBe(1);
    expect(countHits([script('https://herramienta.test/base.js')], ['herramienta.test'])).toBe(1);
  });

  it('esperar y contar usan la misma regla', async () => {
    const calls = [call(GA4, 'en=lead&ep.plan=plan%20b')];
    await expect(waitForNetworkMatch(calls, [], 50, ['tid=G-1', 'ep.plan=plan c'])).rejects.toThrow();
    await expect(waitForNetworkMatch(calls, [], 50, ['tid=G-1', 'ep.plan=plan b'])).resolves.toBeUndefined();
  });
});

it('un parámetro vacío en cualquiera de los envíos del evento es un problema', () => {
  const entry = (plan: unknown) => ({ event: 'custom.track', event_name: 'clic_demo', event_data: { plan, extra: 1 } });
  const item = {
    itemId: 'a',
    interactions: [],
    expectedEvent: 'Clic Demo',
    eventConfig: { id: 'x', name: 'Clic Demo', eventType: 'custom', parameters: [{ key: 'plan' }] },
  };
  expect(describePayloadProblem([entry('a'), entry('')], item)?.problem).toMatch(/sin valor .*plan/);
  expect(describePayloadProblem([entry('a'), entry(0)], item)).toEqual({ problem: '', warnings: ['extra'] });
});

it.each<[string, Partial<QaSuiteItem>, [number, number]]>([
  ['la etiqueta de una conversión', { networkMatchAll: ['label=abc', 'cat=pedido'] }, [0, 2]],
  [
    'solo datos, sin nombrar el evento',
    { platformExpectations: [{ platform: 'google_ads', params: { label: 'x' } }] },
    [1, 0],
  ],
  ['la base de una plataforma', { networkMatchAll: ['google-analytics.com', 'tid=G-1'] }, [0, 0]],
  [
    'solo la cuenta, sin saber si es una base',
    { platformExpectations: [{ platform: 'meta', accountId: '1' }] },
    [0, 0],
  ],
  [
    'solo la cuenta, en un tag que no es una base',
    { isBase: false, platformExpectations: [{ platform: 'google_ads', accountId: '1' }] },
    [1, 0],
  ],
  ['datos de una base', { isBase: true, platformExpectations: [{ platform: 'clarity', params: { a: 'b' } }] }, [0, 0]],
  ['la vista de página', { isBase: false, networkMatchAll: ['tid=G-1', 'en=page_view'] }, [0, 0]],
  [
    'un evento del sitio que provoca el clic',
    { expectedEvent: 'lead', platformExpectations: [{ platform: 'ga4', event: 'lead' }] },
    [1, 0],
  ],
])('con un clic, %s', (_name, item, [expectations, fragments]) => {
  const found = expectedFromAction({
    itemId: 'a',
    interactions: [{ type: 'click', selector: '#a' }],
    expectedEvent: '',
    ...item,
  });
  expect([found.expectations.length, found.fragments.length]).toEqual([expectations, fragments]);
});

it.each([
  ['un flujo con una acción en algún paso', { steps: [{ trigger: 'click' }, { trigger: 'storage-change' }] }, 1],
  ['un flujo sin acciones', { steps: [{ trigger: 'page-view' }, { trigger: 'storage-change' }] }, 0],
  [
    'varios triggers, todos de acción',
    { trigger: 'click', multiTriggerMode: 'or', triggers: [{ trigger: 'click' }, { trigger: 'submit' }] },
    1,
  ],
  [
    'varios triggers y uno puede salir al cargar',
    { trigger: 'click', multiTriggerMode: 'or', triggers: [{ trigger: 'click' }, { trigger: 'element-visible' }] },
    0,
  ],
  [
    'todos los triggers, con una acción entre ellos',
    {
      trigger: 'element-visible',
      multiTriggerMode: 'and',
      triggers: [{ trigger: 'element-visible' }, { trigger: 'click' }],
    },
    1,
  ],
])('lo que se espera de la acción en %s', (_name, eventConfig, count) => {
  const item = {
    itemId: 'a',
    interactions: [{ type: 'click' as const, selector: '#a' }],
    expectedEvent: 'purchase',
    eventConfig,
    platformExpectations: [{ platform: 'ga4' as const, event: 'purchase' }],
  };
  expect(expectedFromAction(item).expectations).toHaveLength(count);
});
