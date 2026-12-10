import { describe, it, expect } from 'vitest';
import { contextQaStatus, contextQaBadge } from './context-qa-status';
import { QA_STATUS_BADGE_VARIANT } from './qa-status';
import { buildTagContexts, type ApprovalGroupRow } from './tag-context';
import type { GtmEntity, PendingItem } from './types';

function tag(id: string, name: string, raw: Record<string, unknown> = {}): GtmEntity {
  return { entityType: 'tag', entityId: id, name, raw };
}
function variable(id: string, name: string): GtmEntity {
  return { entityType: 'variable', entityId: id, name, raw: { type: 'dlv' } };
}

function pendingItem(id: string, overrides: Partial<PendingItem> = {}): PendingItem {
  return {
    id,
    workspaceId: 'w',
    entityType: 'tag',
    entityId: id,
    entityName: `entity ${id}`,
    requestedAt: '',
    qaStatus: 'pending',
    qaSpec: {},
    lastQaResult: null,
    ...overrides,
  };
}

function contextOf(rows: ApprovalGroupRow[]) {
  return buildTagContexts(rows).contexts[0];
}

/** Variable con su referencia `{{...}}` en el raw del tag, para que quede DENTRO del contexto. */
function tagWithVariable(tagId: string, pending: PendingItem, v: GtmEntity, vPending: PendingItem): ApprovalGroupRow[] {
  return [
    {
      entity: tag(tagId, 'GA4 - purchase', { parameter: [{ key: 'event', value: `{{${v.name}}}` }] }),
      pendingItem: pending,
    },
    { entity: v, pendingItem: vPending },
  ];
}

describe('contextQaStatus', () => {
  it('sin ninguna pieza con pending item devuelve null (sin ciclo de QA)', () => {
    const context = contextOf([{ entity: tag('tag-1', 'Tag sin QA', {}) }]);
    expect(contextQaStatus(context)).toBeNull();
  });

  it('aprobado en el tag y en todas las piezas → approved', () => {
    const tags = tagWithVariable(
      'tag-1',
      pendingItem('t1', { qaStatus: 'approved' }),
      variable('v-1', 'dlv - moneda'),
      pendingItem('v1', { qaStatus: 'approved' })
    );
    const context = contextOf(tags);
    expect(context.variables.map((row) => row.entity.entityId)).toEqual(['v-1']);
    expect(contextQaStatus(context)).toBe('approved');
  });

  it('una pieza en in_review pisa el approved del tag (el contexto entero está en revisión)', () => {
    const context = contextOf(
      tagWithVariable(
        'tag-1',
        pendingItem('t1', { qaStatus: 'approved' }),
        variable('v-1', 'dlv - monto_carrito'),
        pendingItem('v1', { qaStatus: 'in_review' })
      )
    );
    expect(contextQaStatus(context)).toBe('in_review');
  });

  it('una pieza pending pisa el approved del tag (mismo criterio que el gate de publicación)', () => {
    const context = contextOf(
      tagWithVariable(
        'tag-1',
        pendingItem('t1', { qaStatus: 'approved' }),
        variable('v-1', 'dlv - monto_carrito'),
        pendingItem('v1', { qaStatus: 'pending' })
      )
    );
    expect(contextQaStatus(context)).toBe('pending');
  });

  it('la marca rejectedAt gana sobre cualquier estado de QA', () => {
    const context = contextOf(
      tagWithVariable(
        'tag-1',
        pendingItem('t1', { qaStatus: 'in_review' }),
        variable('v-1', 'dlv - monto_carrito'),
        pendingItem('v1', { qaStatus: 'approved', rejectedAt: '2026-01-01', rejectedNote: 'n' })
      )
    );
    expect(contextQaStatus(context)).toBe('rejected');
  });

  it('la marca rejectedAt del propio tag también gana', () => {
    const context = contextOf([
      {
        entity: tag('tag-1', 'GA4 - purchase', {}),
        pendingItem: pendingItem('t1', { qaStatus: 'approved', rejectedAt: '2026-01-01' }),
      },
    ]);
    expect(contextQaStatus(context)).toBe('rejected');
  });
});

describe('contextQaBadge', () => {
  it('mapea a label/variant/icon: in_review → warning, approved → success, rejected → destructive', () => {
    expect(contextQaBadge('in_review').label).toBe('En revisión');
    expect(contextQaBadge('in_review').variant).toBe('warning');
    expect(contextQaBadge('approved').variant).toBe('success');
    expect(contextQaBadge('rejected').label).toBe('Rechazado');
    expect(contextQaBadge('rejected').variant).toBe('destructive');
    expect(contextQaBadge('pending').label).toBe('Pendiente');
  });

  it('manual_required respeta la variante definida en QA_STATUS_BADGE_VARIANT, sin pisarla con un valor propio', () => {
    expect(contextQaBadge('manual_required').variant).toBe(QA_STATUS_BADGE_VARIANT.manual_required);
  });

  it('ninguna pastilla de estado de QA usa la variante primary (bg-primary sólido, reservado para botones — ver ui/badge.tsx)', () => {
    const statuses = ['pending', 'approved', 'in_review', 'paused', 'manual_required', 'rejected'] as const;
    for (const status of statuses) {
      expect(contextQaBadge(status).variant).not.toBe('primary');
    }
  });
});
