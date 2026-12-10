import { describe, it, expect } from 'vitest';
import { countPendingNeedingAction, countReadyForApproval, needsQaAction } from './sidebar-badges';
import type { ContainerState, GtmEntity, PendingItem, WorkspaceDiff } from './types';

function pendingItem(overrides: Partial<PendingItem> = {}): PendingItem {
  return {
    id: `pi-${Math.random()}`,
    workspaceId: 'w1',
    entityType: 'tag',
    entityId: 't1',
    entityName: 'Tag 1',
    requestedAt: '2026-09-15T00:00:00.000Z',
    qaStatus: 'pending',
    qaSpec: {},
    lastQaResult: null,
    ...overrides,
  };
}

function entity(entityId: string, entityType: GtmEntity['entityType'] = 'tag', raw: unknown = {}): GtmEntity {
  return { entityType, entityId, name: `Entidad ${entityId}`, raw };
}

function state(entities: GtmEntity[]): ContainerState {
  return {
    tags: entities.filter((e) => e.entityType === 'tag'),
    triggers: entities.filter((e) => e.entityType === 'trigger'),
    variables: entities.filter((e) => e.entityType === 'variable'),
  };
}

function diff(live: GtmEntity[], workspace: GtmEntity[]): WorkspaceDiff {
  return { live: state(live), workspace: state(workspace), delta: null, customHtmlDiffs: [], pauseReasons: {} };
}

describe('needsQaAction/countPendingNeedingAction', () => {
  it('pending/in_review/manual_required cuentan como que necesitan acción', () => {
    const items = [pendingItem({ qaStatus: 'pending' }), pendingItem({ qaStatus: 'in_review' }), pendingItem({ qaStatus: 'manual_required' })];

    expect(items.every(needsQaAction)).toBe(true);
    expect(countPendingNeedingAction(items)).toBe(3);
  });

  it('approved sin rechazo no necesita acción (ya está resuelto)', () => {
    const item = pendingItem({ qaStatus: 'approved' });

    expect(needsQaAction(item)).toBe(false);
    expect(countPendingNeedingAction([item])).toBe(0);
  });

  it('approved pero con rejectedAt sí necesita acción (rechazado, hay que corregirlo)', () => {
    const item = pendingItem({ qaStatus: 'approved', rejectedAt: '2026-09-15T00:00:00.000Z' });

    expect(needsQaAction(item)).toBe(true);
    expect(countPendingNeedingAction([item])).toBe(1);
  });

  it('sin items, la cantidad es 0', () => {
    expect(countPendingNeedingAction([])).toBe(0);
  });
});

describe('countReadyForApproval', () => {
  it('un tag agregado sin pending item cuenta directo (mismo criterio que isReadyForApprovalQueue: sin pending item = nunca necesitó QA, ej. un cambio manual en GTM o un renombre puro)', () => {
    const d = diff([], [entity('t1')]);

    expect(countReadyForApproval(d, [])).toBe(1);
  });

  it('un tag agregado con su pending item en approved cuenta como listo', () => {
    const d = diff([], [entity('t1')]);
    const items = [pendingItem({ entityId: 't1', qaStatus: 'approved' })];

    expect(countReadyForApproval(d, items)).toBe(1);
  });

  it('un tag agregado con pending item todavía en pending NO cuenta (falta QA)', () => {
    const d = diff([], [entity('t1')]);
    const items = [pendingItem({ entityId: 't1', qaStatus: 'pending' })];

    expect(countReadyForApproval(d, items)).toBe(0);
  });

  it('un trigger/variable modificado cuenta directo, sin pending item (nunca pasan por QA)', () => {
    const d = diff([entity('tr1', 'trigger', { name: 'A' })], [entity('tr1', 'trigger', { name: 'B' })]);

    expect(countReadyForApproval(d, [])).toBe(1);
  });

  it('un tag eliminado (sin pending item, GTM nunca lo pide) cuenta directo', () => {
    const d = diff([entity('t1')], []);

    expect(countReadyForApproval(d, [])).toBe(1);
  });

  it('suma agregados + modificados + eliminados elegibles de las 3 colecciones', () => {
    const d = diff(
      [entity('removed-tag'), entity('mod-trigger', 'trigger', { v: 1 })],
      [entity('added-var', 'variable'), entity('mod-trigger', 'trigger', { v: 2 })]
    );

    expect(countReadyForApproval(d, [])).toBe(3);
  });

  it('un tag nuevo con su trigger nuevo es UNA fila de la cola, igual que en la pantalla de Aprobación', () => {
    const d = diff([], [entity('t1', 'tag', { firingTriggerId: ['tr1'] }), entity('tr1', 'trigger')]);

    expect(countReadyForApproval(d, [])).toBe(1);
  });

  it('sin cambios en el diff, la cantidad es 0', () => {
    const raw = { name: 'GA4' };
    const d = diff([entity('t1', 'tag', raw)], [entity('t1', 'tag', raw)]);

    expect(countReadyForApproval(d, [])).toBe(0);
  });
});
