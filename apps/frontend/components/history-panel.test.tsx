/**
 * Historial de publicaciones + revertir/borrar (REQUIREMENTS.md "⑥") — el
 * gate real de aprobación vive server-side (approvalRecordId, ver
 * .claude/rules/security.md); esto prueba que la UI no ofrezca acciones
 * sobre la versión vigente ni a quien no tiene rol approver+, que "Borrar"
 * deje un estado cancelable, y que hacer click en una fila abra el detalle.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithQueryClient } from '../test-utils';
import { HistoryPanel } from './history-panel';
import { api } from '../lib/api-client';
import type { GtmProperty, PropertyRole, PublishHistoryEntry } from '../lib/types';

vi.mock('../lib/api-client', () => ({ api: { get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn() } }));
vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  usePathname: () => '/history',
}));

function property(alias: string): GtmProperty {
  return {
    alias,
    accountId: 'a',
    containerId: 'c',
    credentialsRef: 'r',
    activeWorkspaceId: 'ws1',
    qaEnvironmentId: null,
    organizationId: null,
    containerPublicId: null,
    baseUrl: null,
    description: null,
    taggingStyles: ['sdk'],
  };
}

function entry(
  id: string,
  containerVersionId: string,
  overrides: Partial<PublishHistoryEntry> = {}
): PublishHistoryEntry {
  return {
    id,
    propertyAlias: 'sitio-web',
    containerVersionId,
    publishedAt: new Date('2026-01-01').toISOString(),
    approvedBy: 'ana@ejemplo.com',
    isRollback: false,
    rolledBackFromVersionId: null,
    deletedAt: null,
    daysUntilDeletion: null,
    ...overrides,
  };
}

interface MockOverrides {
  properties?: GtmProperty[];
  history?: PublishHistoryEntry[];
  role?: PropertyRole | null;
}

/** `history` es mutable a propósito: los mocks de POST/DELETE la modifican in-place, para que un refetch tras invalidar la query vea el cambio — mismo patrón que lib/demo-data.ts. */
function setupApiMocks(overrides: MockOverrides = {}) {
  const history = overrides.history ?? [];
  vi.mocked(api.get).mockImplementation(async (path: string) => {
    if (path === '/properties') return overrides.properties ?? [property('sitio-web')];
    // Clonar en cada fetch: TanStack Query hace structural sharing por valor — devolver
    // siempre la misma referencia mutada in-place no dispara un nuevo render tras invalidar.
    if (path.includes('/publish-history')) return history.map((row) => ({ ...row }));
    if (path.includes('/my-role')) return { role: overrides.role ?? 'approver' };
    return [];
  });
  vi.mocked(api.post).mockImplementation(async (path: string) => {
    if (path.endsWith('/deletion-request')) {
      const id = path.split('/').at(-2);
      const target = history.find((row) => row.id === id);
      if (target) {
        target.deletedAt = new Date().toISOString();
        target.daysUntilDeletion = 30;
      }
      return { deletedAt: target?.deletedAt, daysUntilDeletion: 30 };
    }
    return { published: true };
  });
  vi.mocked(api.delete).mockImplementation(async (path: string) => {
    if (path.endsWith('/deletion-request')) {
      const id = path.split('/').at(-2);
      const target = history.find((row) => row.id === id);
      if (target) {
        target.deletedAt = null;
        target.daysUntilDeletion = null;
      }
    }
    return { cancelled: true };
  });
  return history;
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('HistoryPanel', () => {
  it('sin propiedad conectada, muestra el estado vacío', async () => {
    setupApiMocks({ properties: [] });
    renderWithQueryClient(<HistoryPanel />);
    await screen.findByText('Conecta una propiedad de GTM para ver su historial.');
  });

  it('sin nada publicado, muestra el estado vacío', async () => {
    setupApiMocks({ history: [] });
    renderWithQueryClient(<HistoryPanel />);
    await screen.findByText('Todavía no se publicó nada en esta propiedad.');
  });

  it('marca la primera entrada como vigente y no le ofrece "Editar"', async () => {
    setupApiMocks({ history: [entry('h1', 'v3'), entry('h2', 'v2'), entry('h3', 'v1')] });
    renderWithQueryClient(<HistoryPanel />);

    await screen.findByText('Versión #v3');
    expect(screen.getByRole('button', { name: 'Vigente' })).toBeDisabled();
    // Solo hay 2 botones "Editar" — nunca sobre la vigente (índice 0).
    expect(screen.getAllByRole('button', { name: 'Editar' })).toHaveLength(2);
  });

  it('marca las entradas de rollback e indica qué versión revirtieron', async () => {
    setupApiMocks({
      history: [entry('h1', 'v3', { isRollback: true, rolledBackFromVersionId: 'v2' }), entry('h2', 'v2')],
    });
    renderWithQueryClient(<HistoryPanel />);

    await screen.findByText('Revertida');
    expect(screen.getByText(/revirtió #v2/)).toBeInTheDocument();
  });

  it('sin rol approver+, las 2 opciones del popup quedan deshabilitadas', async () => {
    setupApiMocks({ history: [entry('h1', 'v2'), entry('h2', 'v1')], role: 'editor' });
    const user = userEvent.setup();
    renderWithQueryClient(<HistoryPanel />);

    await screen.findByText('Versión #v2');
    await user.click(screen.getByRole('button', { name: 'Editar' }));
    const revertir = await screen.findByRole('button', { name: 'Revertir' });
    const borrar = screen.getByRole('button', { name: 'Eliminar' });
    expect(revertir).toBeDisabled();
    expect(borrar).toBeDisabled();
    expect(revertir).toHaveAttribute('title', 'Necesitas ser aprobador o administrador de esta propiedad.');
  });

  it('con rol approver+, Editar → Revertir → confirmar dispara el rollback a la versión elegida', async () => {
    setupApiMocks({ history: [entry('h1', 'v2'), entry('h2', 'v1')], role: 'approver' });
    const user = userEvent.setup();
    renderWithQueryClient(<HistoryPanel />);

    await screen.findByText('Versión #v2');
    await user.click(screen.getByRole('button', { name: 'Editar' }));
    await user.click(await screen.findByRole('button', { name: 'Revertir' }));
    const dialog = await screen.findByRole('alertdialog');
    await user.click(within(dialog).getByRole('button', { name: 'Revertir' }));

    await waitFor(() =>
      expect(api.post).toHaveBeenCalledWith('/properties/sitio-web/rollback', { targetVersionId: 'v1' })
    );
  });

  it('con rol approver+, Editar → Borrar → confirmar deja la versión pendiente de eliminación y cancelable', async () => {
    setupApiMocks({ history: [entry('h1', 'v2'), entry('h2', 'v1')], role: 'approver' });
    const user = userEvent.setup();
    renderWithQueryClient(<HistoryPanel />);

    await screen.findByText('Versión #v2');
    await user.click(screen.getByRole('button', { name: 'Editar' }));
    await user.click(await screen.findByRole('button', { name: 'Eliminar' }));
    const dialog = await screen.findByRole('alertdialog');
    await user.click(within(dialog).getByRole('button', { name: 'Eliminar' }));

    await waitFor(() =>
      expect(api.post).toHaveBeenCalledWith('/properties/sitio-web/publish-history/h2/deletion-request')
    );
    await screen.findByText('Se eliminará en 30 días.');

    await user.click(screen.getByRole('button', { name: 'Cancelar eliminación' }));

    await waitFor(() =>
      expect(api.delete).toHaveBeenCalledWith('/properties/sitio-web/publish-history/h2/deletion-request')
    );
    await screen.findByRole('button', { name: 'Editar' });
  });

  it('click en una fila abre el detalle, click en "Editar" no lo abre', async () => {
    setupApiMocks({ history: [entry('h1', 'v2'), entry('h2', 'v1')], role: 'approver' });
    const user = userEvent.setup();
    renderWithQueryClient(<HistoryPanel />);

    await screen.findByText('Versión #v2');
    await user.click(screen.getByRole('button', { name: 'Editar' }));
    // El popup de "Editar" también usa role="dialog" (Radix Popover) — se distingue por su contenido, no por el rol.
    expect(screen.queryByText('Eventos publicados')).not.toBeInTheDocument();

    await user.keyboard('{Escape}');
    await user.click(screen.getByText('Versión #v1'));

    await screen.findByText('Eventos publicados');
  });

  it('la fila no es un control: el detalle se abre con el botón del título, también con teclado', async () => {
    setupApiMocks({ history: [entry('h1', 'v2'), entry('h2', 'v1')], role: 'approver' });
    const user = userEvent.setup();
    renderWithQueryClient(<HistoryPanel />);

    const open = await screen.findByRole('button', { name: 'Versión #v1' });
    for (const row of screen.getAllByTestId('history-row')) {
      expect(row).not.toHaveAttribute('role');
      expect(row).not.toHaveAttribute('tabindex');
    }
    open.focus();
    await user.keyboard('{Enter}');
    await screen.findByText('Eventos publicados');
  });
});
