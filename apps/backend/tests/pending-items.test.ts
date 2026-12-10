/**
 * Ver DATABASE.md (`pending_items`) y ARCHITECTURE.md 5 (el
 * límite de 3 reintentos se cuenta por fila de esta tabla).
 */
import { describe, it, expect } from 'vitest';
import {
  approveManually,
  getPendingItem,
  recordManualPreviewResult,
  registerPendingItem,
  updatePendingItemQaResult,
} from '../src/gtm/pending-items.js';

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
    expect(approved.reviewedAt).toBeInstanceOf(Date);
  });

  it('lanza AppError al pedir un id desconocido', async () => {
    await expect(getPendingItem('no-existe')).rejects.toThrow(/pending_item desconocido/);
  });

  it('persiste discoveryScreenshot cuando se pasa (foto tomada al descubrir, nunca en QA)', async () => {
    const discoveryScreenshot = { screenshot: 'YmFzZTY0', capturedAt: '2026-09-11T00:00:00.000Z', source: 'automatic' as const };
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

  it('recordManualPreviewResult deja constancia de la corrida sin tocar qaStatus ni lastQaResult (Preview 1 manual, ARCHITECTURE.md 7.8/7.9)', async () => {
    const { id } = await registerPendingItem(
      'demo',
      'ws-1',
      { entityType: 'tag', entityId: 'tag-manual-preview', entityName: '[Agent] GA4' },
      qaSpec
    );
    await updatePendingItemQaResult(id, 'manual_required', { reason: 'bloqueo externo' });

    await recordManualPreviewResult(id, { passed: true, observedDataLayer: [{ event: 'generate_lead' }] }, 'humano@ejemplo.com');

    const item = await getPendingItem(id);
    expect(item.qaStatus).toBe('manual_required'); // no lo cambia
    expect(item.lastQaResult).toEqual({ reason: 'bloqueo externo' }); // tampoco lo pisa
    expect(item.manualPreviewResult).toEqual({ passed: true, observedDataLayer: [{ event: 'generate_lead' }] });
    expect(item.manualPreviewBy).toBe('humano@ejemplo.com');
    expect(item.manualPreviewAt).toBeInstanceOf(Date);
  });

  it('approveManually saca el item de manual_required, setea reviewedAt y deja constancia de quién/por qué', async () => {
    const { id } = await registerPendingItem(
      'demo',
      'ws-1',
      { entityType: 'tag', entityId: 'tag-manual-approve', entityName: '[Agent] GA4' },
      qaSpec
    );
    await updatePendingItemQaResult(id, 'manual_required', { reason: 'bloqueo externo' });

    const approved = await approveManually(id, 'Corrí el preview manual y el evento llega bien — el CAPTCHA es del sitio, no del tag.', 'approver@ejemplo.com');

    expect(approved).toBe(true);
    const item = await getPendingItem(id);
    expect(item.qaStatus).toBe('approved');
    expect(item.reviewedAt).toBeInstanceOf(Date);
    expect(item.manualApprovalNote).toContain('CAPTCHA es del sitio');
    expect(item.manualApprovedBy).toBe('approver@ejemplo.com');
    expect(item.manualApprovedAt).toBeInstanceOf(Date);
  });

  it('approveManually es atómico: una segunda llamada sobre el mismo item ya aprobado devuelve false y no pisa la auditoría de la primera', async () => {
    const { id } = await registerPendingItem(
      'demo',
      'ws-1',
      { entityType: 'tag', entityId: 'tag-manual-approve-race', entityName: '[Agent] GA4' },
      qaSpec
    );
    await updatePendingItemQaResult(id, 'manual_required', { reason: 'bloqueo externo' });

    // Simula dos requests concurrentes (doble click, o dos approvers a la
    // vez) — ambas pasaron el chequeo de rol/estado en el momento en que se
    // dispararon; solo una puede quedar registrada como la aprobación real.
    const [first, second] = await Promise.all([
      approveManually(id, 'Primera revisión: el evento llega bien.', 'approver-a@ejemplo.com'),
      approveManually(id, 'Segunda revisión, distinta nota.', 'approver-b@ejemplo.com'),
    ]);

    expect([first, second].filter(Boolean)).toHaveLength(1); // exactamente una de las dos ganó
    const item = await getPendingItem(id);
    expect(item.qaStatus).toBe('approved');
    // La auditoría corresponde a la que ganó, no a una mezcla de ambas.
    const winnerNote = first ? 'Primera revisión: el evento llega bien.' : 'Segunda revisión, distinta nota.';
    expect(item.manualApprovalNote).toBe(winnerNote);
  });

  it('approveManually sobre un item que NO está en manual_required devuelve false, sin tocarlo', async () => {
    const { id } = await registerPendingItem(
      'demo',
      'ws-1',
      { entityType: 'tag', entityId: 'tag-approve-wrong-state', entityName: '[Agent] GA4' },
      qaSpec
    ); // queda en 'pending'

    const approved = await approveManually(id, 'motivo', 'approver@ejemplo.com');

    expect(approved).toBe(false);
    const item = await getPendingItem(id);
    expect(item.qaStatus).toBe('pending');
    expect(item.manualApprovalNote).toBeNull();
  });
});
