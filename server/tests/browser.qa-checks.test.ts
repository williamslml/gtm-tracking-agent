/** Comprobaciones sobre lo observado: cuántos envíos salieron y con qué datos. */
import { describe, expect, it } from 'vitest';
import { countHits, describePayloadProblem, waitForNetworkMatch } from '../src/browser/qa-checks.js';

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

  it('esperar y contar usan la misma regla', async () => {
    const calls = [call(GA4, 'en=lead&ep.plan=plan%20b')];
    await expect(waitForNetworkMatch(calls, [], 0, ['tid=G-1', 'ep.plan=plan b'])).rejects.toThrow();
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
