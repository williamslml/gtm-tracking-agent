/** La moneda llega completa en ecommerce: sin ella GA4 no cuenta los ingresos. */
import { JSDOM } from 'jsdom';
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const source = readFileSync(new URL('../../sdk/tracking-sdk.js', import.meta.url), 'utf8');

it.each([
  ['USD', 'USD'],
  ['pen', 'PEN'],
  [' eur ', 'EUR'],
])('currency «%s» llega como %s en el evento y en los productos', async (currency, expected) => {
  const { window } = new JSDOM('', { url: 'https://sitio.test/', runScripts: 'outside-only' });
  window.eval(source);
  window.eval(
    `tracker.ecommerce('add_to_cart', {}, { currency: '${currency}', value: 17, price: 'USD 12.50', items: [{ item_id: 'A1', currency: '${currency}' }] })`
  );
  await expect.poll(() => (window as unknown as { dataLayer: unknown[] }).dataLayer.length).toBeGreaterThan(2);
  const event = (window as unknown as { dataLayer: Array<Record<string, never>> }).dataLayer.find(
    (item) => item.event_name === 'add_to_cart'
  );
  expect(event).toMatchObject({
    ecommerce: { currency: expected, value: 17, price: 12.5, items: [{ item_id: 'A1', currency: expected }] },
  });
});
