/**
 * `describeTriggerCondition` — condición legible de un trigger real de GTM
 * (Schema$Condition: `{ type, parameter: [{key:'arg0'}, {key:'arg1'}] }`,
 * ver lib/trigger-condition.ts para la referencia del tipo real).
 */
import { describe, it, expect } from 'vitest';
import { describeTriggerCondition } from './trigger-condition';

describe('describeTriggerCondition', () => {
  it('arma la condición desde filter: variable (sin {{}}), operador traducido y el literal', () => {
    const result = describeTriggerCondition({
      type: 'CLICK',
      filter: [
        {
          type: 'CONTAINS',
          parameter: [
            { key: 'arg0', value: '{{Click Text}}' },
            { key: 'arg1', value: 'Comprar' },
          ],
        },
      ],
    });

    expect(result).toEqual({ variable: 'Click Text', operatorLabel: 'contiene', value: 'Comprar' });
  });

  it('despoja el prefijo [Agent] del nombre de la variable', () => {
    const result = describeTriggerCondition({
      filter: [
        {
          type: 'EQUALS',
          parameter: [
            { key: 'arg0', value: '{{[Agent] dlv - evento}}' },
            { key: 'arg1', value: 'generate_lead' },
          ],
        },
      ],
    });

    expect(result?.variable).toBe('dlv - evento');
    expect(result?.operatorLabel).toBe('es igual a');
  });

  it('usa customEventFilter si no hay filter (trigger de evento personalizado)', () => {
    const result = describeTriggerCondition({
      customEventFilter: [
        {
          type: 'EQUALS',
          parameter: [
            { key: 'arg0', value: '{{_event}}' },
            { key: 'arg1', value: 'purchase' },
          ],
        },
      ],
    });

    expect(result).toEqual({ variable: '_event', operatorLabel: 'es igual a', value: 'purchase' });
  });

  it('operador no mapeado: cae al type crudo de GTM en vez de ocultar el dato', () => {
    const result = describeTriggerCondition({
      filter: [
        {
          type: 'CUSTOM_OPERATOR_NUEVO',
          parameter: [
            { key: 'arg0', value: '{{x}}' },
            { key: 'arg1', value: 'y' },
          ],
        },
      ],
    });

    expect(result?.operatorLabel).toBe('CUSTOM_OPERATOR_NUEVO');
  });

  it('sin filter ni customEventFilter (ej. CLICK simple) → null, nunca inventa una condición', () => {
    expect(describeTriggerCondition({ type: 'CLICK' })).toBeNull();
  });

  it('filter vacío → null', () => {
    expect(describeTriggerCondition({ filter: [] })).toBeNull();
  });

  it('raw sin forma reconocible → null', () => {
    expect(describeTriggerCondition(undefined)).toBeNull();
    expect(describeTriggerCondition(null)).toBeNull();
  });
});
