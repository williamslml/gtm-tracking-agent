/** Pendientes de QA en el estado local. */
import { describe, it, expect } from 'vitest';
import {
  approveManually,
  getPendingItem,
  registerPendingItem,
  updatePendingItemQaResult,
} from '../src/gtm/pending-items.js';
import { readState } from '../src/store/state.js';

const qaSpec = {
  baseUrl: 'https://ejemplo.com',
  interactions: [{ type: 'click' as const, selector: '#btn' }],
  expectedEvent: 'generate_lead',
};

describe('pending items', () => {
  it('registra un item en estado pending con su qaSpec', async () => {
    const { id } = await registerPendingItem(
      'demo',
      'ws-1',
      { entityType: 'trigger', entityId: 't1', entityName: '[Agent] click' },
      qaSpec
    );

    const item = await getPendingItem(id);
    expect(item.qaStatus).toBe('pending');
    expect(item.workspaceId).toBe('ws-1');
    expect(item.qaSpec).toEqual(qaSpec);
    expect(item.lastQaResult).toBeNull();
  });

  it('de una prueba repetida sin aprobar quedan los últimos intentos; lo aprobado y lo ligado a un requerimiento, siempre', async () => {
    const entity = { entityType: 'tag' as const, entityId: 'repetido', entityName: 'GA4' };
    const register = async (extra: object = {}, workspace = 'ws-1') =>
      (await registerPendingItem('demo', workspace, entity, { ...qaSpec, ...extra })).id;
    const ids = () =>
      readState()
        .pendingItems.filter((item) => item.entityId === 'repetido')
        .map((item) => item.id);
    await register();
    const otherWorkspace = await register({}, 'ws-aislado');
    const approved = await register();
    await updatePendingItemQaResult(approved, 'approved', { passed: true }, 'huella');
    const otherEvent = await register({ expectedEvent: 'purchase' });
    const later: string[] = [];
    for (let i = 0; i < 9; i++) later.push(await register());
    const linked = (
      await registerPendingItem('demo', 'ws-1', entity, qaSpec, undefined, null, { requirementId: 'req-1' })
    ).id;
    const last = await register();
    expect(ids()).toEqual([otherWorkspace, approved, otherEvent, ...later.slice(-5), linked, last]);
  });

  it('actualiza el estado y el último resultado de QA', async () => {
    const { id } = await registerPendingItem(
      'demo',
      'ws-1',
      { entityType: 'tag', entityId: 'tag1', entityName: '[Agent] GA4' },
      qaSpec
    );

    await updatePendingItemQaResult(id, 'in_review', { passed: false, error: 'timeout' });

    const item = await getPendingItem(id);
    expect(item.qaStatus).toBe('in_review');
    expect(item.lastQaResult).toEqual({ passed: false, error: 'timeout' });
  });

  it('setea reviewedAt solo cuando el resultado es "approved" — "Fecha de revisión"/columna "Revisado" en Aprobación', async () => {
    const { id } = await registerPendingItem(
      'demo',
      'ws-1',
      { entityType: 'tag', entityId: 'tag2', entityName: '[Agent] GA4' },
      qaSpec
    );
    expect((await getPendingItem(id)).reviewedAt).toBeNull();

    await updatePendingItemQaResult(id, 'in_review', { passed: false });
    expect((await getPendingItem(id)).reviewedAt).toBeNull();

    await updatePendingItemQaResult(id, 'approved', { passed: true });
    const approved = await getPendingItem(id);
    expect(approved.reviewedAt).toMatch(/^\d{4}-\d\d-\d\dT/);
  });

  it('lanza AppError al pedir un id desconocido', async () => {
    await expect(getPendingItem('no-existe')).rejects.toThrow(/No existe el pendiente/);
  });

  it('persiste discoveryScreenshot cuando se pasa (foto tomada al descubrir, nunca en QA)', async () => {
    const discoveryScreenshot = { file: 'C:/evidencia/captura.png', capturedAt: '2026-09-11T00:00:00.000Z' };
    const { id } = await registerPendingItem(
      'demo',
      'ws-1',
      { entityType: 'tag', entityId: 'tag-discovery-shot', entityName: '[Agent] GA4' },
      qaSpec,
      undefined,
      discoveryScreenshot
    );

    const item = await getPendingItem(id);
    expect(item.discoveryScreenshot).toEqual(discoveryScreenshot);
  });

  it('discoveryScreenshot queda null cuando no se pasa ninguno (comportamiento por defecto)', async () => {
    const { id } = await registerPendingItem(
      'demo',
      'ws-1',
      { entityType: 'tag', entityId: 'tag-no-discovery-shot', entityName: '[Agent] GA4' },
      qaSpec
    );

    const item = await getPendingItem(id);
    expect(item.discoveryScreenshot).toBeNull();
  });

  it('approveManually saca el item de manual_required, setea reviewedAt y deja constancia de quién/por qué', async () => {
    const { id } = await registerPendingItem(
      'demo',
      'ws-1',
      { entityType: 'tag', entityId: 'tag-manual-approve', entityName: '[Agent] GA4' },
      qaSpec
    );
    await updatePendingItemQaResult(id, 'manual_required', { reason: 'bloqueo externo' }, 'huella-1');

    const approved = await approveManually(
      id,
      'Corrí el preview manual y el evento llega bien — el CAPTCHA es del sitio, no del tag.',
      'approver@ejemplo.com',
      'huella-1'
    );

    expect(approved).toBe(true);
    const item = await getPendingItem(id);
    expect(item.qaStatus).toBe('approved');
    expect(item.reviewedAt).toMatch(/^\d{4}-\d\d-\d\dT/);
    expect(item.manualApprovalNote).toContain('CAPTCHA es del sitio');
    expect(item.manualApprovedBy).toBe('approver@ejemplo.com');
    expect(item.approvedFingerprint).toBe('huella-1');
    expect(item.manualApprovedAt).toMatch(/^\d{4}-\d\d-\d\dT/);
  });

  it('approveManually es atómico: una segunda llamada sobre el mismo item ya aprobado devuelve false y no pisa la auditoría de la primera', async () => {
    const { id } = await registerPendingItem(
      'demo',
      'ws-1',
      { entityType: 'tag', entityId: 'tag-manual-approve-race', entityName: '[Agent] GA4' },
      qaSpec
    );
    await updatePendingItemQaResult(id, 'manual_required', { reason: 'bloqueo externo' }, 'huella-1');

    // Simula dos requests concurrentes (doble click, o dos approvers a la
    // vez) — ambas pasaron el chequeo de rol/estado en el momento en que se
    // dispararon; solo una puede quedar registrada como la aprobación real.
    const [first, second] = await Promise.all([
      approveManually(id, 'Primera revisión: el evento llega bien.', 'approver-a@ejemplo.com', 'huella-1'),
      approveManually(id, 'Segunda revisión, distinta nota.', 'approver-b@ejemplo.com', 'huella-1'),
    ]);

    expect([first, second].filter(Boolean)).toHaveLength(1); // exactamente una de las dos ganó
    const item = await getPendingItem(id);
    expect(item.qaStatus).toBe('approved');
    // La auditoría corresponde a la que ganó, no a una mezcla de ambas.
    const winnerNote = first ? 'Primera revisión: el evento llega bien.' : 'Segunda revisión, distinta nota.';
    expect(item.manualApprovalNote).toBe(winnerNote);
  });

  it('approveManually no vale para una configuración distinta de la que probó el QA', async () => {
    const { id } = await registerPendingItem(
      'demo',
      'ws-1',
      { entityType: 'tag', entityId: 'tag-otra-huella', entityName: 'GA4' },
      qaSpec
    );
    await updatePendingItemQaResult(id, 'manual_required', null, 'huella-1');
    expect(await approveManually(id, 'nota', 'a@ejemplo.com', 'huella-2')).toBe(false);
    expect((await getPendingItem(id)).qaStatus).toBe('manual_required');
  });

  it('approveManually sobre un item que NO está en manual_required devuelve false, sin tocarlo', async () => {
    const { id } = await registerPendingItem(
      'demo',
      'ws-1',
      { entityType: 'tag', entityId: 'tag-approve-wrong-state', entityName: '[Agent] GA4' },
      qaSpec
    ); // queda en 'pending'

    const approved = await approveManually(id, 'motivo', 'approver@ejemplo.com', 'huella-1');

    expect(approved).toBe(false);
    const item = await getPendingItem(id);
    expect(item.qaStatus).toBe('pending');
    expect(item.manualApprovalNote).toBeNull();
  });

  it('un intento que se va a repetir no toca lo aprobado; un resultado nuevo lo reemplaza', async () => {
    const { id } = await registerPendingItem(
      'demo',
      'ws-1',
      { entityType: 'tag', entityId: 'tag-tarde', entityName: 'GA4' },
      qaSpec
    );
    await updatePendingItemQaResult(id, 'approved', { passed: true }, 'huella-2');
    await updatePendingItemQaResult(id, 'pending', { passed: false });
    expect(await getPendingItem(id)).toMatchObject({
      qaStatus: 'approved',
      lastQaResult: { passed: true },
      approvedFingerprint: 'huella-2',
    });

    await updatePendingItemQaResult(id, 'in_review', { passed: false });
    expect(await getPendingItem(id)).toMatchObject({
      qaStatus: 'in_review',
      approvedFingerprint: null,
      reviewedAt: null,
    });
  });
});
