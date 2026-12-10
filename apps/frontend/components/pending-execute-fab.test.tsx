/**
 * FAB "Validar" — corre QA sobre lo seleccionado o, sin selección, sobre
 * todo lo elegible (mismo comportamiento por defecto que ya tenía "Correr
 * QA"). El estado de carga/éxito es el real de la mutation, nunca un
 * setTimeout fijo.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { toast } from 'sonner';
import { renderWithQueryClient } from '../test-utils';
import { PendingExecuteFab } from './pending-execute-fab';
import { api } from '../lib/api-client';
import type { TagContext } from '../lib/tag-context';
import type { PendingItem } from '../lib/types';

vi.mock('../lib/api-client', () => ({ api: { get: vi.fn(), post: vi.fn(), put: vi.fn() } }));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() } }));

beforeEach(() => {
  vi.clearAllMocks();
});

function pendingItem(overrides: Partial<PendingItem> = {}): PendingItem {
  return {
    id: 'p1',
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

function context(id: string, name: string, qaStatus: PendingItem['qaStatus'] = 'pending'): TagContext {
  return {
    tag: {
      entity: { entityType: 'tag', entityId: `entity-${id}`, name, raw: {} },
      pendingItem: pendingItem({ id, entityId: `entity-${id}`, entityName: name, qaStatus }),
    },
    triggers: [],
    parameters: [],
    variables: [],
  };
}

describe('PendingExecuteFab', () => {
  it('sin rol editor+, queda deshabilitado', () => {
    renderWithQueryClient(
      <PendingExecuteFab propertyAlias="sitio-web" workspaceId="ws1" selectedIds={[]} contexts={[context('p1', 'GA4 - purchase')]} canRun={false} />
    );
    expect(screen.getByRole('button', { name: /Validar/ })).toBeDisabled();
  });

  it('sin selección, el modal de confirmación lista TODOS los contextos elegibles', async () => {
    const user = userEvent.setup();
    const contexts = [context('p1', 'GA4 - purchase'), context('p2', 'GA4 - add_to_cart', 'in_review')];
    renderWithQueryClient(
      <PendingExecuteFab propertyAlias="sitio-web" workspaceId="ws1" selectedIds={[]} contexts={contexts} canRun />
    );

    await user.click(screen.getByRole('button', { name: /Validar/ }));

    expect(screen.getByText('GA4 - purchase')).toBeInTheDocument();
    expect(screen.getByText('GA4 - add_to_cart')).toBeInTheDocument();
  });

  it('con selección, el modal lista solo lo seleccionado y confirmar manda itemIds', async () => {
    const user = userEvent.setup();
    vi.mocked(api.post).mockResolvedValue({ containerVersionId: 'v-1', queued: 1 });
    const contexts = [context('p1', 'GA4 - purchase'), context('p2', 'GA4 - add_to_cart', 'in_review')];
    renderWithQueryClient(
      <PendingExecuteFab propertyAlias="sitio-web" workspaceId="ws1" selectedIds={['p1']} contexts={contexts} canRun />
    );

    await user.click(screen.getByRole('button', { name: /Validar/ }));
    expect(screen.getByText('GA4 - purchase')).toBeInTheDocument();
    expect(screen.queryByText('GA4 - add_to_cart')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Confirmar' }));

    await waitFor(() =>
      expect(api.post).toHaveBeenCalledWith('/properties/sitio-web/pending-items/run-qa', { workspaceId: 'ws1', itemIds: ['p1'] })
    );
  });

  it('sin nada elegible para correr, avisa por toast en vez de abrir un modal vacío', async () => {
    const user = userEvent.setup();
    const approved = context('p1', 'GA4 - purchase', 'approved');
    renderWithQueryClient(
      <PendingExecuteFab propertyAlias="sitio-web" workspaceId="ws1" selectedIds={[]} contexts={[approved]} canRun />
    );

    await user.click(screen.getByRole('button', { name: /Validar/ }));
    expect(toast.info).toHaveBeenCalledWith('No hay ningún tag pendiente de validar en este workspace.');
    expect(screen.queryByRole('button', { name: 'Confirmar' })).not.toBeInTheDocument();
  });

  it('si la corrida falla, avisa por toast en vez de fingir éxito', async () => {
    const user = userEvent.setup();
    vi.mocked(api.post).mockRejectedValue(new Error('el servidor no respondió'));
    renderWithQueryClient(
      <PendingExecuteFab propertyAlias="sitio-web" workspaceId="ws1" selectedIds={[]} contexts={[context('p1', 'GA4 - purchase')]} canRun />
    );

    await user.click(screen.getByRole('button', { name: /Validar/ }));
    await user.click(screen.getByRole('button', { name: 'Confirmar' }));

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('el servidor no respondió'));
  });
});
