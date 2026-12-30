/**
 * Validación mínima de `EventConfig` previa a la prueba (browser/event-config.ts) —
 * convierte el timeout opaco de Playwright en un mensaje accionable cuando el
 * config no puede disparar nunca (sin selector, sin name...).
 */
import { describe, expect, it } from 'vitest';
import { describeEventConfigProblem } from '../src/browser/event-config.js';

describe('describeEventConfigProblem', () => {
  it('un config completo (id, name, trigger, selector) no tiene problema', () => {
    expect(
      describeEventConfigProblem({ id: 'evt-1', name: 'button_click', trigger: 'click', selector: '#btn' })
    ).toBeNull();
  });

  it('nombra los campos faltantes de la base (id, name, trigger)', () => {
    expect(describeEventConfigProblem(undefined)).toContain('id, name, trigger');
    expect(describeEventConfigProblem({})).toContain('id, name, trigger');
    expect(describeEventConfigProblem({ id: 'evt-1' })).toContain('name, trigger');
    expect(describeEventConfigProblem({ id: 'evt-1', name: ' ', trigger: 'click' })).toContain('name');
  });

  it('exige selector para un trigger delegado (sin él el motor nunca dispara)', () => {
    const problem = describeEventConfigProblem({ id: 'evt-1', name: 'button_click', trigger: 'click' });
    expect(problem).toContain('selector');
    expect(problem).toContain('browser_find_element');
  });

  it('un evento con pasos no necesita trigger propio, pero cada paso sí, con su selector', () => {
    const flow = (steps: object[]) => describeEventConfigProblem({ id: 'f', name: 'flujo', steps });
    expect(flow([{ trigger: 'click', selector: '#a' }, { trigger: 'storage-change' }])).toBeNull();
    expect(flow([])).toMatch(/al menos un paso/);
    expect(flow([{ trigger: 'click', selector: '#a' }, { selector: '#b' }])).toMatch(/paso 2 .* no tiene "trigger"/);
    expect(flow([{ trigger: 'attribute-change' }])).toMatch(/paso 1 .*necesita "selector"/);
    expect(describeEventConfigProblem({ id: 'f', steps: [{ trigger: 'timer' }] })).toMatch(/falta name/);
  });

  it('las señales que observan un elemento también exigen selector', () => {
    for (const trigger of ['focusin', 'keydown', 'element-removed', 'text-change', 'visible-time']) {
      expect(describeEventConfigProblem({ id: 'e', name: 'n', trigger }), trigger).toMatch(/necesita "selector"/);
    }
    for (const trigger of ['timer', 'page-leave', 'scroll-depth'])
      expect(describeEventConfigProblem({ id: 'e', name: 'n', trigger }), trigger).toBeNull();
  });

  it('no exige selector en triggers que no son delegados (page-view) ni en multi-trigger', () => {
    expect(describeEventConfigProblem({ id: 'evt-1', name: 'page_view', trigger: 'page-view' })).toBeNull();
    expect(
      describeEventConfigProblem({
        id: 'evt-1',
        name: 'secuencia',
        trigger: 'click',
        triggers: [{ trigger: 'click', selector: '#paso-1' }],
      })
    ).toBeNull();
  });
});
