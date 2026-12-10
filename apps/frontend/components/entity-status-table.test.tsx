import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { CheckCircle2 } from 'lucide-react';
import { EntityStatusTable } from './entity-status-table';
import { formatDate } from '../lib/catalog-format';
import { isContextQaEligible } from './pending-filter-chips';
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

const noBadge = () => null;

describe('EntityStatusTable', () => {
  it('click en la fila llama a onSelectContext; con selección, click en el checkbox no (stopPropagation)', async () => {
    const user = userEvent.setup();
    const onSelectContext = vi.fn();
    const onToggleSelect = vi.fn();
    const ctx = context({ pendingItem: pendingItem({ id: 'p1', qaStatus: 'pending' }) });

    render(
      <EntityStatusTable
        contexts={[ctx]}
        badgeFor={noBadge}
        selection={{ selectedIds: [], onToggleSelect, isEligible: isContextQaEligible }}
        onSelectContext={onSelectContext}
      />
    );

    await user.click(screen.getByRole('checkbox', { name: 'Seleccionar GA4 - purchase' }));
    expect(onToggleSelect).toHaveBeenCalledWith('p1');
    expect(onSelectContext).not.toHaveBeenCalled();

    await user.click(screen.getByTestId('entity-row-tag-1'));
    expect(onSelectContext).toHaveBeenCalledWith(ctx);
  });

  it('sin `selection`, no dibuja la columna de checkbox (caso Aprobación)', () => {
    const ctx = context({ pendingItem: pendingItem({ qaStatus: 'pending' }) });
    render(<EntityStatusTable contexts={[ctx]} badgeFor={noBadge} onSelectContext={vi.fn()} />);

    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
  });

  it('un tag aprobado sin rechazo tiene el checkbox deshabilitado', () => {
    const ctx = context({ pendingItem: pendingItem({ qaStatus: 'approved' }) });
    render(
      <EntityStatusTable
        contexts={[ctx]}
        badgeFor={noBadge}
        selection={{ selectedIds: [], onToggleSelect: vi.fn(), isEligible: isContextQaEligible }}
        onSelectContext={vi.fn()}
      />
    );

    expect(screen.getByRole('checkbox', { name: 'Seleccionar GA4 - purchase' })).toBeDisabled();
  });

  it('un tag de Custom HTML muestra el tipo "Custom HTML" en vez de "Tag"', () => {
    const ctx = context({ raw: { type: 'html' } });
    render(<EntityStatusTable contexts={[ctx]} badgeFor={noBadge} onSelectContext={vi.fn()} />);

    expect(screen.getByText('Custom HTML')).toBeInTheDocument();
  });

  it('el badge de la fila lo decide `badgeFor` — la tabla no sabe si es estado de QA o resultado de publicación', () => {
    const ctx = context();
    render(
      <EntityStatusTable
        contexts={[ctx]}
        badgeFor={() => ({ label: 'Se publicará', variant: 'success', icon: CheckCircle2 })}
        onSelectContext={vi.fn()}
      />
    );

    expect(screen.getByText('Se publicará')).toBeInTheDocument();
  });

  it('sin contextos, muestra el mensaje vacío (personalizable)', () => {
    render(<EntityStatusTable contexts={[]} badgeFor={noBadge} emptyMessage="Nada por acá." onSelectContext={vi.fn()} />);
    expect(screen.getByText('Nada por acá.')).toBeInTheDocument();
  });

  it('sin `showRequestedAt`/`showReviewedAt`, no dibuja "Creado" ni "Revisado" (default)', () => {
    const ctx = context({ pendingItem: pendingItem({ reviewedAt: new Date().toISOString() }) });
    render(<EntityStatusTable contexts={[ctx]} badgeFor={noBadge} onSelectContext={vi.fn()} />);

    expect(screen.queryByRole('columnheader', { name: 'Creado' })).not.toBeInTheDocument();
    expect(screen.queryByRole('columnheader', { name: 'Revisado' })).not.toBeInTheDocument();
  });

  it('con `showRequestedAt` (Pendientes), muestra "Creado" con la fecha en que se pidió QA', () => {
    const requestedAt = '2026-01-05T12:00:00.000Z';
    const ctx = context({ pendingItem: pendingItem({ requestedAt }) });
    render(<EntityStatusTable contexts={[ctx]} badgeFor={noBadge} showRequestedAt onSelectContext={vi.fn()} />);

    expect(screen.getByRole('columnheader', { name: 'Creado' })).toBeInTheDocument();
    expect(screen.getByText(formatDate(requestedAt))).toBeInTheDocument();
  });

  it('con `showReviewedAt` (Aprobación), muestra "Revisado" — "—" si nunca se aprobó', () => {
    const reviewedAt = '2026-01-06T12:00:00.000Z';
    const approved = context({
      entityId: 'tag-1',
      pendingItem: pendingItem({ qaStatus: 'approved', reviewedAt }),
    });
    const neverReviewed = context({ entityId: 'tag-2', name: 'GA4 - legado' });
    render(
      <EntityStatusTable contexts={[approved, neverReviewed]} badgeFor={noBadge} showReviewedAt onSelectContext={vi.fn()} />
    );

    expect(screen.getByRole('columnheader', { name: 'Revisado' })).toBeInTheDocument();
    expect(screen.getByText(formatDate(reviewedAt))).toBeInTheDocument();
    expect(screen.getAllByText('—')).toHaveLength(1);
  });
});
