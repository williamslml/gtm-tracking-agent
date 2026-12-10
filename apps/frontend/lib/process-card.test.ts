import { describe, expect, it } from 'vitest';
import { buildProcessCard } from './process-card';

let next = 0;
const tool = (toolName: string, extra: Record<string, unknown> = {}) => ({
  type: 'dynamic-tool',
  toolCallId: `t${next++}`,
  toolName,
  state: 'output-available',
  input: {},
  output: { ok: true },
  ...extra,
});
const failed = (toolName: string) => tool(toolName, { output: { isError: true } });
const report = (input: Record<string, unknown>) => tool('chat_report_process', { input: { title: 'Proceso', summary: 'Resumen', status: 'completed', ...input } });

describe('buildProcessCard', () => {
  it('no crea tarjeta para una respuesta de solo conversación', () => {
    expect(buildProcessCard([{ type: 'text', text: 'Hola' }])).toBeNull();
  });

  it('toma los pasos de lo que se ejecutó y el resto de lo que declara el modelo', () => {
    const card = buildProcessCard([tool('browser_find_element'), tool('gtm_register_pending_item'), report({ details: [{ label: 'Evento', value: 'click' }] })], {
      stepTimes: { t0: 1000 },
    });
    expect(card).toMatchObject({ status: 'completed', title: 'Proceso', summary: 'Resumen', details: [{ label: 'Evento', value: 'click' }] });
    expect(card!.steps.map((step) => step.label)).toHaveLength(2);
  });

  it('no da por completado lo que falló ni lo que no tuvo ninguna acción', () => {
    expect(buildProcessCard([tool('browser_find_element'), failed('gtm_create_tag'), report({})])!.status).toBe('in_review');
    expect(buildProcessCard([report({})])!.status).toBe('in_review');
    // Un reintento que salió bien sí cuenta, y el intento fallido no se muestra.
    const retried = buildProcessCard([failed('gtm_create_tag'), tool('gtm_create_tag'), report({})])!;
    expect(retried.status).toBe('completed');
    expect(retried.steps).toHaveLength(1);
  });

  it('sin tarjeta declarada, deduce el estado de lo ejecutado', () => {
    expect(buildProcessCard([tool('gtm_register_pending_item')])).toMatchObject({ status: 'completed', title: 'Seguimiento listo para validar' });
    expect(buildProcessCard([tool('browser_find_element')])).toMatchObject({ status: 'in_review', title: 'Revisión del pedido' });
  });

  it('mientras responde muestra lo que está en curso y todavía no pide nada', () => {
    const card = buildProcessCard([tool('browser_find_element', { state: 'input-available', output: undefined }), report({ question: { text: '¿Sí?', options: ['Sí', 'No'] } })], {
      streaming: true,
    })!;
    expect(card.status).toBe('running');
    expect(card.steps).toMatchObject([{ done: false }]);
    expect(card.question).toBeUndefined();
  });

  it('queda pendiente mientras se espera la selección en el sitio', () => {
    expect(buildProcessCard([tool('browser_request_manual_pick'), report({ status: 'completed' })], { awaitingPick: true })!.status).toBe('pending');
  });

  it('no marca completado si todavía pide algo, ni muestra opciones y campo a la vez', () => {
    const asked = buildProcessCard([
      tool('browser_find_element'),
      report({ question: { text: '¿Sigo?', options: ['Sí', 'No'] }, request: { text: 'Dato', field: 'text' } }),
    ])!;
    expect(asked).toMatchObject({ status: 'in_review', request: undefined });
    expect(buildProcessCard([tool('browser_find_element'), report({ request: { text: 'Envía la dirección', field: 'url' } })])!.status).toBe('pending');
  });

  it('un seguimiento registrado queda completado y lleva a validarlo, sin preguntas sueltas', () => {
    const card = buildProcessCard([tool('gtm_register_pending_item'), report({ status: 'in_review', question: { text: '¿Quieres continuar?', options: ['Sí', 'No'] } })])!;
    expect(card).toMatchObject({ status: 'completed', readyToValidate: true, question: undefined });
  });

  it('muestra todo el flujo con el estado de cada etapa, contando turnos anteriores', () => {
    const card = buildProcessCard([tool('gtm_create_tag'), failed('gtm_register_pending_item')], {
      previousParts: [tool('browser_find_element')],
    })!;
    expect(Object.fromEntries(card.stages.map((stage) => [stage.id, stage.status]))).toEqual({
      prepare: 'skipped',
      page: 'done',
      existing: 'skipped',
      setup: 'done',
      check: 'skipped',
      register: 'problem',
      platform: 'skipped',
      qa: 'pending',
      publish: 'pending',
    });
  });

  it('toma el estado de la validación del elemento registrado', () => {
    const parts = [tool('gtm_register_pending_item', { input: { entity: { entityId: '107' } } })];
    const qa = (pendingItems: Array<{ id: string; entityId: string; qaStatus: 'approved' | 'in_review' }>) =>
      buildProcessCard(parts, { pendingItems })!.stages.find((stage) => stage.id === 'qa')!.status;
    expect(qa([])).toBe('pending');
    expect(qa([{ id: 'p', entityId: '107', qaStatus: 'approved' }])).toBe('done');
    expect(qa([{ id: 'p', entityId: '107', qaStatus: 'in_review' }])).toBe('problem');
    // Una validación que ya terminó no sigue girando.
    const ended = buildProcessCard(parts, { validatingId: 'p', pendingItems: [{ id: 'p', entityId: '107', qaStatus: 'in_review' }] })!;
    expect(ended.stages.find((stage) => stage.id === 'qa')!.status).toBe('problem');
  });

  it('pregunta el destino mientras no se haya elegido y ofrece validar ahí mismo', () => {
    const parts = [tool('gtm_register_pending_item', { input: { entity: { entityId: '107' } } })];
    const options = { platforms: [{ alias: 'GA4 test', platform: 'ga4' }], pendingItems: [{ id: 'p', entityId: '107', qaStatus: 'pending' as const }] };
    const asking = buildProcessCard(parts, options)!;
    expect(asking.platformChoices).toHaveLength(1);
    expect(asking.validateItemId).toBe('p');
    const chosen = buildProcessCard(parts, { ...options, userTexts: ['Envía a "GA4 test"'] })!;
    expect(chosen.platformChoices).toHaveLength(0);
    expect(chosen.stages.find((stage) => stage.id === 'platform')!.status).toBe('done');
  });

  it('ignora datos mal formados de la tarjeta', () => {
    const card = buildProcessCard([tool('browser_find_element'), report({ status: 'publicado', question: { text: '¿?', options: ['Una'] }, details: 'x', request: null })])!;
    expect(card).toMatchObject({ status: 'in_review', question: undefined, request: undefined, details: [] });
  });
});
