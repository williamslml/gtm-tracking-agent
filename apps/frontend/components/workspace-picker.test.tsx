/**
 * Selector unificado del sidebar (pedido explícito, ver Sidebar-plantilla.htm
 * en la raíz del repo) — reemplaza a OrganizationSwitcher + PropertySwitcher
 * apilados. Un botón abre un diálogo de 2 columnas: organizaciones
 * (izquierda, cambia la organización activa al clickear) y propiedades de
 * esa organización (derecha, selección múltiple real).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithQueryClient } from '../test-utils';
import { WorkspacePicker } from './workspace-picker';
import { api } from '../lib/api-client';
import { authClient } from '../lib/auth-client';
import type { GtmProperty } from '../lib/types';

vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock('../lib/api-client', () => ({ api: { get: vi.fn(), post: vi.fn(), put: vi.fn() } }));
vi.mock('../lib/auth-client', () => ({
  authClient: {
    useSession: vi.fn(),
    useListOrganizations: vi.fn(),
    useActiveOrganization: vi.fn(),
    organization: { create: vi.fn(), setActive: vi.fn() },
  },
}));

const mockReplace = vi.fn();
const mockSearchParams = vi.fn(() => new URLSearchParams());
vi.mock('next/navigation', () => ({
  useSearchParams: () => mockSearchParams(),
  useRouter: () => ({ replace: mockReplace, push: vi.fn() }),
  usePathname: () => '/',
}));

function property(alias: string, containerPublicId: string | null = null): GtmProperty {
  return {
    alias,
    accountId: 'a',
    containerId: 'c',
    credentialsRef: 'r',
    activeWorkspaceId: 'ws',
    qaEnvironmentId: null,
    organizationId: 'org-1',
    containerPublicId,
    baseUrl: null,
    description: null,
    taggingStyles: ['sdk'],
  };
}

const ORG_ATTACH = { id: 'org-1', name: 'Attach' };
const ORG_ACME = { id: 'org-2', name: 'Acme Corp' };

beforeEach(() => {
  vi.clearAllMocks();
  mockSearchParams.mockReturnValue(new URLSearchParams());
  // Identidad real de sesión — userId distinto de demo-user-1 → isDemoMode=false
  // y el badge del contador se resuelve contra la API (no el fallback del sandbox).
  vi.mocked(authClient.useSession).mockReturnValue({
    data: { user: { id: 'real-user-1' } },
    isPending: false,
  } as unknown as ReturnType<typeof authClient.useSession>);
  vi.mocked(authClient.useListOrganizations).mockReturnValue({
    data: [ORG_ATTACH, ORG_ACME],
    isPending: false,
  } as unknown as ReturnType<typeof authClient.useListOrganizations>);
  vi.mocked(authClient.useActiveOrganization).mockReturnValue({
    data: ORG_ATTACH,
    isPending: false,
  } as unknown as ReturnType<typeof authClient.useActiveOrganization>);
  vi.mocked(api.get).mockImplementation(async (path: string) => {
    if (path === '/properties') return [property('sitio-web', 'GTM-P84291'), property('landing-promo')];
    if (path === '/organizations/my-roles')
      return [
        { organizationId: 'org-1', role: 'owner' },
        { organizationId: 'org-2', role: 'member' },
      ];
    if (path === '/organizations/active-property-counts') return { 'org-1': 2 };
    return [];
  });
});

describe('WorkspacePicker', () => {
  it('el botón muestra la organización activa, su rol, cuántas propiedades tiene activas, y un resumen de las seleccionadas', async () => {
    renderWithQueryClient(<WorkspacePicker />);
    await waitFor(() => expect(screen.getByText('2 activos')).toBeInTheDocument());
    expect(screen.getByText('Attach')).toBeInTheDocument();
    expect(screen.getByText('Propietario')).toBeInTheDocument();
  });

  it('el botón muestra "Inactivo" cuando la organización activa no tiene propiedades conectadas', async () => {
    vi.mocked(api.get).mockImplementation(async (path: string) => {
      if (path === '/properties') return [];
      if (path === '/organizations/my-roles')
        return [
          { organizationId: 'org-1', role: 'owner' },
          { organizationId: 'org-2', role: 'member' },
        ];
      return [];
    });
    renderWithQueryClient(<WorkspacePicker />);
    expect(await screen.findByText('Inactivo')).toBeInTheDocument();
  });

  it('al abrir, lista las organizaciones y las propiedades de la organización activa', async () => {
    const user = userEvent.setup();
    renderWithQueryClient(<WorkspacePicker />);
    await waitFor(() => expect(screen.getByText('Attach')).toBeInTheDocument());

    await user.click(screen.getByText('Attach'));

    expect(await screen.findByText('Acme Corp')).toBeInTheDocument();
    expect(screen.getByText('landing-promo')).toBeInTheDocument();
  });

  it('muestra el id real de GTM (GTM-XXXXXXX) al lado del alias cuando la propiedad lo tiene guardado', async () => {
    const user = userEvent.setup();
    renderWithQueryClient(<WorkspacePicker />);
    await waitFor(() => expect(screen.getByText('Attach')).toBeInTheDocument());
    await user.click(screen.getByText('Attach'));

    expect(await screen.findByText('GTM-P84291')).toBeInTheDocument();
  });

  it('clickear otra organización la activa de inmediato', async () => {
    const user = userEvent.setup();
    vi.mocked(authClient.organization.setActive).mockResolvedValue({ data: null, error: null } as Awaited<
      ReturnType<typeof authClient.organization.setActive>
    >);
    renderWithQueryClient(<WorkspacePicker />);
    await waitFor(() => expect(screen.getByText('Attach')).toBeInTheDocument());
    await user.click(screen.getByText('Attach'));

    await screen.findByText('Acme Corp');
    // El nombre quedó subrayado y abre el detalle (stopPropagation) — clickear
    // el resto de la fila (acá, el badge de rol) es lo que cambia de organización.
    await user.click(screen.getByText('Integrante'));

    await waitFor(() => expect(authClient.organization.setActive).toHaveBeenCalledWith({ organizationId: 'org-2' }));
  });

  it('marcar una propiedad y aplicar actualiza la URL con ?properties=', async () => {
    const user = userEvent.setup();
    renderWithQueryClient(<WorkspacePicker />);
    await waitFor(() => expect(screen.getByText('Attach')).toBeInTheDocument());
    await user.click(screen.getByText('Attach'));

    await user.click(await screen.findByText('landing-promo'));
    await user.click(screen.getByRole('button', { name: 'Guardar' }));

    await waitFor(() =>
      expect(mockReplace).toHaveBeenCalledWith(expect.stringContaining('properties=sitio-web%2Clanding-promo'))
    );
  });

  it('cerrar con la X no aplica el borrador (gap real de auditoría: ya no hay botón "Cancelar" redundante con la X)', async () => {
    const user = userEvent.setup();
    renderWithQueryClient(<WorkspacePicker />);
    await waitFor(() => expect(screen.getByText('Attach')).toBeInTheDocument());
    await user.click(screen.getByText('Attach'));

    await user.click(await screen.findByText('landing-promo'));
    expect(screen.queryByRole('button', { name: 'Cancelar' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Cerrar' }));

    expect(mockReplace).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByText('Acme Corp')).not.toBeInTheDocument());
  });

  it('cambiar de organización vuelve a pedir la lista de propiedades (bug de fuga cross-organización, parte 2: antes quedaba la caché de la organización anterior)', async () => {
    const user = userEvent.setup();
    vi.mocked(authClient.organization.setActive).mockResolvedValue({ data: null, error: null } as Awaited<
      ReturnType<typeof authClient.organization.setActive>
    >);
    renderWithQueryClient(<WorkspacePicker />);
    await waitFor(() => expect(screen.getByText('Attach')).toBeInTheDocument());
    const propertiesCallsBefore = vi.mocked(api.get).mock.calls.filter(([path]) => path === '/properties').length;

    await user.click(screen.getByText('Attach'));
    await screen.findByText('Acme Corp');
    await user.click(screen.getByText('Integrante'));

    await waitFor(() => {
      const propertiesCallsAfter = vi.mocked(api.get).mock.calls.filter(([path]) => path === '/properties').length;
      expect(propertiesCallsAfter).toBeGreaterThan(propertiesCallsBefore);
    });
  });

  it('un alias de propiedad que quedó en la URL de otra organización se descarta al cambiar de organización', async () => {
    const user = userEvent.setup();
    mockSearchParams.mockReturnValue(new URLSearchParams('properties=prop-de-attach'));
    vi.mocked(authClient.organization.setActive).mockResolvedValue({ data: null, error: null } as Awaited<
      ReturnType<typeof authClient.organization.setActive>
    >);
    let activeOrgProperties = [property('prop-de-attach')];
    vi.mocked(api.get).mockImplementation(async (path: string) => {
      if (path === '/properties') return activeOrgProperties;
      if (path === '/organizations/my-roles')
        return [
          { organizationId: 'org-1', role: 'owner' },
          { organizationId: 'org-2', role: 'member' },
        ];
      return [];
    });
    renderWithQueryClient(<WorkspacePicker />);
    await waitFor(() => expect(screen.getByText('Attach')).toBeInTheDocument());

    activeOrgProperties = [property('prop-de-acme')];
    await user.click(screen.getByText('Attach'));
    await screen.findByText('Acme Corp');
    await user.click(screen.getByText('Integrante'));

    const dialog = screen.getByRole('dialog');
    await waitFor(() => expect(within(dialog).getByText('prop-de-acme')).toBeInTheDocument());
    expect(within(dialog).queryByText('prop-de-attach')).not.toBeInTheDocument();
  });

  it('no deja marcar una tercera propiedad activa a la vez', async () => {
    const user = userEvent.setup();
    const threeProperties = [property('p1'), property('p2'), property('p3')];
    vi.mocked(api.get).mockImplementation(async (path: string) => {
      if (path === '/properties') return threeProperties;
      if (path === '/organizations/my-roles')
        return [
          { organizationId: 'org-1', role: 'owner' },
          { organizationId: 'org-2', role: 'member' },
        ];
      return [];
    });
    renderWithQueryClient(<WorkspacePicker />);
    await waitFor(() => expect(screen.getByText('Attach')).toBeInTheDocument());
    await user.click(screen.getByText('Attach'));
    const dialog = await screen.findByRole('dialog');
    await within(dialog).findByText('p1');

    // Sin `?properties=` en la URL, useActiveProperties() ya arranca con la
    // primera propiedad activa (p1) — el draft del diálogo copia eso al
    // abrir. Marcar 1 más (p2) llega al tope de 2.
    await user.click(within(dialog).getByText('p2'));
    expect(await within(dialog).findByText('Máximo 2 propiedades activas a la vez.')).toBeInTheDocument();

    await user.click(within(dialog).getByText('p3'));
    await user.click(within(dialog).getByRole('button', { name: 'Guardar' }));

    await waitFor(() => expect(mockReplace).toHaveBeenCalled());
    const [[url]] = mockReplace.mock.calls;
    expect(url).not.toContain('p3');
  });

  it('clickear el ícono de información de una organización abre el popup de detalles, sin cambiar la organización activa', async () => {
    const user = userEvent.setup();
    renderWithQueryClient(<WorkspacePicker />);
    await waitFor(() => expect(screen.getByText('Attach')).toBeInTheDocument());
    await user.click(screen.getByText('Attach'));
    const dialog = await screen.findByRole('dialog');
    await within(dialog).findByText('Acme Corp');

    await user.click(within(dialog).getByRole('button', { name: 'Detalles de "Attach"' }));

    expect(await screen.findByText('Detalles de la organización')).toBeInTheDocument();
    expect(authClient.organization.setActive).not.toHaveBeenCalled();
  });
});
