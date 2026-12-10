/**
 * Absorbe lo que antes cubría organization-row-actions.test.tsx — la lógica
 * de renombrar/eliminar se movió acá (ver workspace-picker.tsx, el chevron
 * de cada organización abre este popup en vez de mostrar los botones sueltos
 * en la fila).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithQueryClient } from '../test-utils';
import { OrganizationDetailsDialog } from './organization-details-dialog';
import { api } from '../lib/api-client';
import { authClient } from '../lib/auth-client';

vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock('../lib/api-client', () => ({ api: { get: vi.fn(), post: vi.fn(), delete: vi.fn() } }));
vi.mock('../lib/auth-client', () => ({
  authClient: {
    organization: { update: vi.fn() },
    $store: { notify: vi.fn() },
  },
}));

beforeEach(() => {
  vi.clearAllMocks();
});

function renderDialog(overrides: Partial<React.ComponentProps<typeof OrganizationDetailsDialog>> = {}) {
  const onOpenChange = vi.fn();
  const props = {
    open: true,
    onOpenChange,
    organizationId: 'org-1',
    organizationName: 'Attach',
    role: 'owner' as const,
    ...overrides,
  };
  renderWithQueryClient(<OrganizationDetailsDialog {...props} />);
  return { onOpenChange };
}

describe('OrganizationDetailsDialog', () => {
  it('muestra el nombre y el rol de la organización', async () => {
    vi.mocked(api.get).mockResolvedValue({
      pendingDeletion: false,
      requestedAt: null,
      daysUntilDeletion: null,
      propertyCount: 0,
    });
    renderDialog();

    expect(await screen.findByText('Attach')).toBeInTheDocument();
    expect(screen.getByText('Propietario')).toBeInTheDocument();
  });

  it('un owner puede cambiar el nombre', async () => {
    const user = userEvent.setup();
    vi.mocked(api.get).mockResolvedValue({
      pendingDeletion: false,
      requestedAt: null,
      daysUntilDeletion: null,
      propertyCount: 0,
    });
    vi.mocked(authClient.organization.update).mockResolvedValue({ data: null, error: null } as Awaited<
      ReturnType<typeof authClient.organization.update>
    >);
    renderDialog();
    await screen.findByText('Attach');

    await user.click(screen.getByRole('button', { name: 'Cambiar nombre' }));
    const input = screen.getByRole('textbox');
    await user.clear(input);
    await user.type(input, 'Attach Nuevo');
    await user.click(screen.getByRole('button', { name: 'Guardar' }));

    await waitFor(() =>
      expect(authClient.organization.update).toHaveBeenCalledWith({
        organizationId: 'org-1',
        data: { name: 'Attach Nuevo' },
      })
    );
  });

  it('un member no ve ninguna acción, solo el nombre', async () => {
    vi.mocked(api.get).mockResolvedValue({
      pendingDeletion: false,
      requestedAt: null,
      daysUntilDeletion: null,
      propertyCount: 0,
    });
    renderDialog({ role: 'member' });

    await screen.findByText('Attach');
    expect(screen.queryByRole('button', { name: 'Cambiar nombre' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Eliminar organización' })).not.toBeInTheDocument();
  });

  it('organización sin propiedades: eliminar es inmediato, sin bullets', async () => {
    const user = userEvent.setup();
    vi.mocked(api.get).mockResolvedValue({
      pendingDeletion: false,
      requestedAt: null,
      daysUntilDeletion: null,
      propertyCount: 0,
    });
    vi.mocked(api.post).mockResolvedValue({ deleted: true });
    const { onOpenChange } = renderDialog();
    await screen.findByText('Attach');

    await user.click(screen.getByRole('button', { name: 'Eliminar organización' }));
    expect(await screen.findByText('¿Eliminar "Attach"?')).toBeInTheDocument();
    expect(screen.getByText(/no tiene ninguna propiedad conectada/)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Eliminar' }));

    await waitFor(() => expect(api.post).toHaveBeenCalledWith('/organizations/org-1/deletion-request'));
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  });

  it('organización con propiedades: el aviso muestra los 3 bullets (desconexión, eliminación en 90 días, restauración manual)', async () => {
    const user = userEvent.setup();
    vi.mocked(api.get).mockResolvedValue({
      pendingDeletion: false,
      requestedAt: null,
      daysUntilDeletion: null,
      propertyCount: 2,
    });
    renderDialog();
    await screen.findByText('Attach');

    await user.click(screen.getByRole('button', { name: 'Eliminar organización' }));

    expect(await screen.findByText(/Desconexión inmediata/)).toBeInTheDocument();
    expect(screen.getByText(/Eliminación definitiva/)).toBeInTheDocument();
    expect(screen.getByText(/Restauración manual/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Programar eliminación' })).toBeInTheDocument();
  });

  it('un owner puede eliminar una organización sin necesidad de tenerla activa (pedido explícito)', async () => {
    const user = userEvent.setup();
    vi.mocked(api.get).mockResolvedValue({
      pendingDeletion: false,
      requestedAt: null,
      daysUntilDeletion: null,
      propertyCount: 0,
    });
    vi.mocked(api.post).mockResolvedValue({ deleted: true });
    renderDialog({ organizationId: 'org-2' });
    await screen.findByText('Attach');

    expect(await screen.findByRole('button', { name: 'Eliminar organización' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Eliminar organización' }));
    await user.click(screen.getByRole('button', { name: 'Eliminar' }));

    await waitFor(() => expect(api.post).toHaveBeenCalledWith('/organizations/org-2/deletion-request'));
  });
});
