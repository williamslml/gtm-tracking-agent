/**
 * Huella de la etiqueta y el activador de un evento publicado
 * (catalog/config-fingerprint.ts): distingue «se publicó la corrección de este
 * evento» de «se publicó otra cosa en la misma propiedad».
 */
import { describe, expect, it } from 'vitest';
import { correctionBaselineFor, eventConfigFingerprint, isCorrectionPublished } from '../src/catalog/config-fingerprint.js';

const tag = {
  tagId: '10',
  name: '[Agent] Compra',
  type: 'html',
  fingerprint: '111',
  parameter: [{ type: 'template', key: 'html', value: '<script>track("#comprar")</script>' }],
  firingTriggerId: ['20'],
};
const trigger = { triggerId: '20', name: 'Clic comprar', type: 'customEvent', fingerprint: '222', customEventFilter: [] };

const row = (configFingerprint: string | null, overrides: Record<string, unknown> = {}) => ({
  tagName: 'Compra',
  tagType: 'html',
  triggerName: 'Clic comprar',
  triggerType: 'customEvent',
  triggerCondition: 'customEvent',
  triggerConditionDetail: null,
  parameters: [{ name: 'html', source: 'fijo', type: 'template', description: 'Código' }],
  configFingerprint,
  ...overrides,
});

describe('eventConfigFingerprint', () => {
  it('no cambia por datos que no son configuración (huella de GTM, nombre, orden de claves)', () => {
    const base = eventConfigFingerprint(tag, trigger);
    expect(eventConfigFingerprint({ ...tag, fingerprint: '999', name: 'Otro nombre' }, { ...trigger, fingerprint: '888' })).toBe(base);
    const reordered = { firingTriggerId: ['20'], parameter: tag.parameter, type: 'html' };
    expect(eventConfigFingerprint(reordered, trigger)).toBe(base);
  });

  it('cambia si cambia la etiqueta o el activador', () => {
    const base = eventConfigFingerprint(tag, trigger);
    const newSelector = { ...tag, parameter: [{ type: 'template', key: 'html', value: '<script>track("#pagar")</script>' }] };
    expect(eventConfigFingerprint(newSelector, trigger)).not.toBe(base);
    expect(eventConfigFingerprint(tag, { ...trigger, type: 'click' })).not.toBe(base);
  });
});

describe('isCorrectionPublished', () => {
  it('solo cuenta como publicada si cambió la huella de ESTE evento', () => {
    const baseline = correctionBaselineFor(row('huella-a'));
    expect(isCorrectionPublished(row('huella-a'), baseline)).toBe(false);
    expect(isCorrectionPublished(row('huella-b'), baseline)).toBe(true);
    expect(isCorrectionPublished(row('huella-b'), null)).toBe(false);
  });

  it('una fila vieja sin huella que se republica sin cambios no cuenta como corregida', () => {
    const baseline = correctionBaselineFor(row(null));
    // Ahora la fila trae la huella completa, pero lo publicado es igual.
    expect(isCorrectionPublished(row('huella-nueva'), baseline)).toBe(false);
    // Una descripción editada a mano tampoco es un cambio de configuración.
    expect(
      isCorrectionPublished(row('huella-nueva', { parameters: [{ name: 'html', source: 'fijo', type: 'template', description: 'Otra' }] }), baseline)
    ).toBe(false);
    expect(isCorrectionPublished(row('huella-nueva', { triggerType: 'click' }), baseline)).toBe(true);
  });
});
