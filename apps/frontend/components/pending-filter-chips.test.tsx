import { describe, it, expect, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { PendingFilterChips, filterContexts, isContextQaEligible } from './pending-filter-chips';
import type { TagContext } from '../lib/tag-context';
import type { PendingItem } from '../lib/types';

function pendingItem(overrides: Partial<PendingItem> = {}): PendingItem {
  return {
    id: 'item-1',
    workspaceId: 'ws1',
    entityType: 'tag',
    entityId: 'tag-1',
    entityName: 'GA4 - purchase',
    requestedAt: new Date().toISOString(),
    qaStatus: 'pending',
    qaSpec: null,
    lastQaResult: null,
    ...overrides,
  };
}

function context(
  overrides: { entityId?: string; name?: string; raw?: Record<string, unknown>; pendingItem?: PendingItem } = {}
): TagContext {
  return {
    tag: {
      entity: {
        entityType: 'tag',
        entityId: overrides.entityId ?? 'tag-1',
        name: overrides.name ?? 'GA4 - purchase',
        raw: overrides.raw ?? {},
      },
      pendingItem: overrides.pendingItem,
    },
    triggers: [],
    parameters: [],
    variables: [],
  };
}

describe('isContextQaEligible', () => {
  it('sin pending item, no es elegible', () => {
    expect(isContextQaEligible(context())).toBe(false);
  });

  it('aprobado sin rechazo, no es elegible', () => {
    expect(isContextQaEligible(context({ pendingItem: pendingItem({ qaStatus: 'approved' }) }))).toBe(false);
  });

  it('pending, in_review o rechazado, es elegible', () => {
    expect(isContextQaEligible(context({ pendingItem: pendingItem({ qaStatus: 'pending' }) }))).toBe(true);
    expect(isContextQaEligible(context({ pendingItem: pendingItem({ qaStatus: 'in_review' }) }))).toBe(true);
    expect(
      isContextQaEligible(context({ pendingItem: pendingItem({ qaStatus: 'approved', rejectedAt: new Date().toISOString() }) }))
    ).toBe(true);
  });
});

describe('filterContexts', () => {
  it('"all" devuelve todo; un estado puntual filtra por el estado agregado del contexto', () => {
    const contexts = [
      context({ pendingItem: pendingItem({ id: 'p1', entityId: 'tag-1', entityName: 'GA4 - purchase', qaStatus: 'approved' }) }),
      context({
        entityId: 'tag-2',
        name: 'GA4 - add_to_cart',
        pendingItem: pendingItem({ id: 'p2', entityId: 'tag-2', entityName: 'GA4 - add_to_cart', qaStatus: 'in_review' }),
      }),
    ];

    expect(filterContexts(contexts, 'all')).toHaveLength(2);
    const inReview = filterContexts(contexts, 'in_review');
    expect(inReview).toHaveLength(1);
    expect(inReview[0].tag.entity.name).toBe('GA4 - add_to_cart');
  });
});

describe('PendingFilterChips', () => {
  it('muestra el conteo de "Todos" y por estado, y avisa el filtro elegido', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    const contexts = [
      context({ pendingItem: pendingItem({ id: 'p1', qaStatus: 'approved' }) }),
      context({ entityId: 'tag-2', pendingItem: pendingItem({ id: 'p2', entityId: 'tag-2', qaStatus: 'in_review' }) }),
    ];

    render(<PendingFilterChips contexts={contexts} value="all" onChange={onChange} />);

    const todos = screen.getByRole('button', { name: /Todos/ });
    expect(within(todos).getByText('2')).toBeInTheDocument();
    const revision = screen.getByRole('button', { name: /En revisión/ });
    expect(within(revision).getByText('1')).toBeInTheDocument();

    await user.click(revision);
    expect(onChange).toHaveBeenCalledWith('in_review');
  });
});
