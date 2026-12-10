/**
 * Gestión de roles por propiedad (RBAC, plan de multitenancy M2/M3) — el
 * gate real vive server-side (`apps/backend/src/lib/authorize.ts`), esto
 * prueba que la UI no ofrezca cambiar accesos a quien no tiene rol admin en
 * la propiedad, y que invitar a la organización solo esté disponible para
 * owner/admin de organización.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { toast } from 'sonner';
import { renderWithQueryClient } from '../test-utils';
import { MembersPanel } from './members-panel';
import { api } from '../lib/api-client';
import { authClient } from '../lib/auth-client';
import type { GtmProperty, PropertyAccessGrant, PropertyRole } from '../lib/types';

vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock('../lib/api-client', () => ({ api: { get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn() } }));
vi.mock('../lib/auth-client', () => ({
  authClient: {
    useSession: vi.fn(),
    useListOrganizations: vi.fn(),
    useActiveOrganization: vi.fn(),
    useActiveMemberRole: vi.fn(),
    organization: { inviteMember: vi.fn(), updateMemberRole: vi.fn(), setActive: vi.fn() },
  },
}));
vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  usePathname: () => '/settings',
}));

function property(alias: string): GtmProperty {
  return {
    alias,
    accountId: 'a',
    containerId: 'c',
    credentialsRef: 'r',
    activeWorkspaceId: 'ws',
    qaEnvironmentId: null,
    organizationId: 'org-1',
    containerPublicId: null,
    baseUrl: null,
    description: null,
    taggingStyles: ['sdk'],
  };
}

const MEMBER_ANA = { id: 'member-1', userId: 'user-ana', role: 'member', user: { email: 'ana@ejemplo.com' } };
const MEMBER_BEN = { id: 'member-2', userId: 'user-ben', role: 'owner', user: { email: 'ben@ejemplo.com' } };

function mockOrg(activeOrganization: { id: string; members: unknown[] } | null) {
  vi.mocked(authClient.useListOrganizations).mockReturnValue({ data: [], isPending: false } as unknown as ReturnType<
    typeof authClient.useListOrganizations
  >);
  vi.mocked(authClient.useActiveOrganization).mockReturnValue({
    data: activeOrganization,
    isPending: false,
  } as unknown as ReturnType<typeof authClient.useActiveOrganization>);
}

function mockOrgMemberRole(role: 'owner' | 'admin' | 'member' | null) {
  vi.mocked(authClient.useActiveMemberRole).mockReturnValue({ data: role ? { role } : null } as ReturnType<
    typeof authClient.useActiveMemberRole
  >);
}

interface ApiOverrides {
  properties?: GtmProperty[];
  propertyRole?: PropertyRole | null;
  grants?: PropertyAccessGrant[];
}

function setupApiMocks(overrides: ApiOverrides = {}) {
  vi.mocked(api.get).mockImplementation(async (path: string) => {
    if (path === '/properties') return overrides.properties ?? [property('sitio-web')];
    if (path.includes('/my-role')) return { role: overrides.propertyRole ?? 'admin' };
    if (path.includes('/access')) return overrides.grants ?? [];
    return [];
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mockOrgMemberRole('member');
  // Sesión real (para useCurrentUser()/useDemoMode()) — nunca la cuenta del modo demo acá, sería un cambio de comportamiento no relacionado con lo que testea este archivo.
  vi.mocked(authClient.useSession).mockReturnValue({
    data: { user: { id: 'user-current', email: 'yo@ejemplo.com', name: 'Yo' } },
    isPending: false,
  } as unknown as ReturnType<typeof authClient.useSession>);
});

describe('MembersPanel', () => {
  it('sin organización activa, pide elegir una', async () => {
    mockOrg(null);
    setupApiMocks();
    renderWithQueryClient(<MembersPanel />);

    await screen.findByText('Elige una organización arriba para administrar a sus integrantes.');
  });

  it('con organización pero sin propiedad conectada, pide elegir una propiedad', async () => {
    mockOrg({ id: 'org-1', members: [MEMBER_ANA] });
    setupApiMocks({ properties: [] });
    renderWithQueryClient(<MembersPanel />);

    await screen.findByText('Elige una propiedad arriba para asignar roles.');
  });

  it('lista los miembros con su rol de organización y su rol de propiedad actual', async () => {
    mockOrg({ id: 'org-1', members: [MEMBER_ANA, MEMBER_BEN] });
    setupApiMocks({ grants: [{ userId: 'user-ana', email: 'ana@ejemplo.com', role: 'editor' }] });
    renderWithQueryClient(<MembersPanel />);

    await screen.findByText('ana@ejemplo.com');
    expect(screen.getByText('ben@ejemplo.com')).toBeInTheDocument();
    expect(await screen.findByLabelText('Rol de ana@ejemplo.com en sitio-web')).toHaveTextContent('Editor');
    expect(screen.getByLabelText('Rol de ben@ejemplo.com en sitio-web')).toHaveTextContent('Sin acceso');
  });

  it('el owner siempre aparece primero y con corona, sin depender de tener una propiedad activa', async () => {
    mockOrg({ id: 'org-1', members: [MEMBER_ANA, MEMBER_BEN] });
    setupApiMocks({ properties: [] }); // sin propiedad activa — antes esto escondía la lista entera
    renderWithQueryClient(<MembersPanel />);

    await screen.findByText('ana@ejemplo.com');
    // La primera fila de la lista es la de ben (owner), antes que ana (member).
    const emails = screen.getAllByText(/@ejemplo\.com$/).map((el) => el.textContent);
    expect(emails[0]).toBe('ben@ejemplo.com');
    expect(screen.getByLabelText('Propietario de la organización')).toBeInTheDocument();
  });

  it('sin rol owner/admin de organización, el rol de cada miembro se muestra de solo lectura (badge), no editable', async () => {
    mockOrg({ id: 'org-1', members: [MEMBER_ANA] });
    setupApiMocks();
    renderWithQueryClient(<MembersPanel />);

    await screen.findByText('ana@ejemplo.com');
    const row = screen.getByText('ana@ejemplo.com').closest('div')!;
    expect(within(row).getByText('Integrante')).toBeInTheDocument();
    expect(screen.queryByLabelText('Rol de organización de ana@ejemplo.com')).not.toBeInTheDocument();
  });

  it('con rol admin de organización, puede editar el rol de un miembro pero NO ve "Owner" como opción', async () => {
    mockOrgMemberRole('admin');
    mockOrg({ id: 'org-1', members: [MEMBER_ANA] });
    setupApiMocks();
    vi.mocked(authClient.organization.updateMemberRole).mockResolvedValue({ error: null } as Awaited<
      ReturnType<typeof authClient.organization.updateMemberRole>
    >);
    const user = userEvent.setup();
    renderWithQueryClient(<MembersPanel />);

    await screen.findByText('ana@ejemplo.com');
    await user.click(screen.getByLabelText('Rol de organización de ana@ejemplo.com'));
    expect(screen.queryByRole('option', { name: 'Propietario' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('option', { name: 'Administrador' }));

    await waitFor(() =>
      expect(authClient.organization.updateMemberRole).toHaveBeenCalledWith({
        memberId: 'member-1',
        role: 'admin',
        organizationId: 'org-1',
      })
    );
  });

  it('con rol owner, ve "Owner" como opción — asignarlo transfiere/comparte la titularidad', async () => {
    mockOrgMemberRole('owner');
    mockOrg({ id: 'org-1', members: [MEMBER_ANA] });
    setupApiMocks();
    vi.mocked(authClient.organization.updateMemberRole).mockResolvedValue({ error: null } as Awaited<
      ReturnType<typeof authClient.organization.updateMemberRole>
    >);
    const user = userEvent.setup();
    renderWithQueryClient(<MembersPanel />);

    await screen.findByText('ana@ejemplo.com');
    await user.click(screen.getByLabelText('Rol de organización de ana@ejemplo.com'));
    await user.click(await screen.findByRole('option', { name: 'Propietario' }));

    await waitFor(() =>
      expect(authClient.organization.updateMemberRole).toHaveBeenCalledWith({
        memberId: 'member-1',
        role: 'owner',
        organizationId: 'org-1',
      })
    );
  });

  it('si Better Auth rechaza el cambio, avisa con el error real', async () => {
    mockOrgMemberRole('owner');
    mockOrg({ id: 'org-1', members: [MEMBER_ANA, MEMBER_BEN] });
    setupApiMocks();
    vi.mocked(authClient.organization.updateMemberRole).mockResolvedValue({
      error: { message: 'No se pudo actualizar el rol' },
    } as Awaited<ReturnType<typeof authClient.organization.updateMemberRole>>);
    const user = userEvent.setup();
    renderWithQueryClient(<MembersPanel />);

    await screen.findByText('ana@ejemplo.com');
    await user.click(screen.getByLabelText('Rol de organización de ana@ejemplo.com'));
    await user.click(await screen.findByRole('option', { name: 'Administrador' }));

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('No se pudo actualizar el rol'));
  });

  it('siendo el único owner y sin nadie más en la organización, su propio rol no se puede cambiar (ni a Admin ni a Miembro)', async () => {
    mockOrgMemberRole('owner');
    mockOrg({ id: 'org-1', members: [MEMBER_BEN] });
    setupApiMocks();
    renderWithQueryClient(<MembersPanel />);

    await screen.findByText('ben@ejemplo.com');
    expect(screen.queryByLabelText('Rol de organización de ben@ejemplo.com')).not.toBeInTheDocument();
    const row = screen.getByText('ben@ejemplo.com').closest('div')!;
    expect(within(row).getByText('Propietario')).toBeInTheDocument();
  });

  it('con 2 owners, cada uno de los dos SÍ puede bajarse a sí mismo (ya no quedaría la organización sin owner)', async () => {
    const otherOwner = { id: 'member-3', userId: 'user-carla', role: 'owner', user: { email: 'carla@ejemplo.com' } };
    mockOrgMemberRole('owner');
    mockOrg({ id: 'org-1', members: [MEMBER_BEN, otherOwner] });
    setupApiMocks();
    vi.mocked(authClient.organization.updateMemberRole).mockResolvedValue({ error: null } as Awaited<
      ReturnType<typeof authClient.organization.updateMemberRole>
    >);
    const user = userEvent.setup();
    renderWithQueryClient(<MembersPanel />);

    await screen.findByText('ben@ejemplo.com');
    await user.click(screen.getByLabelText('Rol de organización de ben@ejemplo.com'));
    await user.click(await screen.findByRole('option', { name: 'Administrador' }));

    await waitFor(() =>
      expect(authClient.organization.updateMemberRole).toHaveBeenCalledWith({
        memberId: 'member-2',
        role: 'admin',
        organizationId: 'org-1',
      })
    );
  });

  it('sin rol admin en la propiedad, los selects de rol quedan deshabilitados', async () => {
    mockOrg({ id: 'org-1', members: [MEMBER_ANA] });
    setupApiMocks({ propertyRole: 'editor', grants: [] });
    renderWithQueryClient(<MembersPanel />);

    await screen.findByText('ana@ejemplo.com');
    expect(await screen.findByLabelText('Rol de ana@ejemplo.com en sitio-web')).toBeDisabled();
  });

  it('con rol admin en la propiedad, cambiar el select a un rol otorga el acceso', async () => {
    mockOrg({ id: 'org-1', members: [MEMBER_ANA] });
    setupApiMocks({ propertyRole: 'admin', grants: [] });
    vi.mocked(api.post).mockResolvedValue([{ userId: 'user-ana', email: 'ana@ejemplo.com', role: 'approver' }]);
    const user = userEvent.setup();
    renderWithQueryClient(<MembersPanel />);

    await screen.findByText('ana@ejemplo.com');
    await user.click(await screen.findByLabelText('Rol de ana@ejemplo.com en sitio-web'));
    await user.click(await screen.findByRole('option', { name: 'Aprobador' }));

    await waitFor(() =>
      expect(api.post).toHaveBeenCalledWith('/properties/sitio-web/access', { userId: 'user-ana', role: 'approver' })
    );
  });

  it('elegir "Sin acceso" pide confirmación antes de revocar (gap real de auditoría)', async () => {
    mockOrg({ id: 'org-1', members: [MEMBER_ANA] });
    setupApiMocks({
      propertyRole: 'admin',
      grants: [{ userId: 'user-ana', email: 'ana@ejemplo.com', role: 'editor' }],
    });
    vi.mocked(api.delete).mockResolvedValue([]);
    const user = userEvent.setup();
    renderWithQueryClient(<MembersPanel />);

    await screen.findByText('ana@ejemplo.com');
    await user.click(await screen.findByLabelText('Rol de ana@ejemplo.com en sitio-web'));
    await user.click(await screen.findByRole('option', { name: 'Sin acceso' }));

    expect(await screen.findByText('¿Quitar el acceso de ana@ejemplo.com?')).toBeInTheDocument();
    expect(api.delete).not.toHaveBeenCalled();
  });

  it('cambiar el select a "Sin acceso" y confirmar revoca el acceso existente', async () => {
    mockOrg({ id: 'org-1', members: [MEMBER_ANA] });
    setupApiMocks({
      propertyRole: 'admin',
      grants: [{ userId: 'user-ana', email: 'ana@ejemplo.com', role: 'editor' }],
    });
    vi.mocked(api.delete).mockResolvedValue([]);
    const user = userEvent.setup();
    renderWithQueryClient(<MembersPanel />);

    await screen.findByText('ana@ejemplo.com');
    await user.click(await screen.findByLabelText('Rol de ana@ejemplo.com en sitio-web'));
    await user.click(await screen.findByRole('option', { name: 'Sin acceso' }));
    await user.click(await screen.findByRole('button', { name: 'Quitar acceso' }));

    await waitFor(() => expect(api.delete).toHaveBeenCalledWith('/properties/sitio-web/access/user-ana'));
  });

  it('cancelar la confirmación de "Sin acceso" no revoca nada', async () => {
    mockOrg({ id: 'org-1', members: [MEMBER_ANA] });
    setupApiMocks({
      propertyRole: 'admin',
      grants: [{ userId: 'user-ana', email: 'ana@ejemplo.com', role: 'editor' }],
    });
    vi.mocked(api.delete).mockResolvedValue([]);
    const user = userEvent.setup();
    renderWithQueryClient(<MembersPanel />);

    await screen.findByText('ana@ejemplo.com');
    await user.click(await screen.findByLabelText('Rol de ana@ejemplo.com en sitio-web'));
    await user.click(await screen.findByRole('option', { name: 'Sin acceso' }));
    await user.click(await screen.findByRole('button', { name: 'Cancelar' }));

    expect(api.delete).not.toHaveBeenCalled();
    expect(screen.queryByText('¿Quitar el acceso de ana@ejemplo.com?')).not.toBeInTheDocument();
  });

  it('gap real de auditoría: el select de rol de propiedad se deshabilita mientras hay una mutación en curso', async () => {
    mockOrg({ id: 'org-1', members: [MEMBER_ANA] });
    setupApiMocks({ propertyRole: 'admin', grants: [] });
    let resolvePost: (value: unknown) => void = () => {};
    vi.mocked(api.post).mockImplementation(
      () =>
        new Promise((resolve) => {
          resolvePost = resolve;
        })
    );
    const user = userEvent.setup();
    renderWithQueryClient(<MembersPanel />);

    await screen.findByText('ana@ejemplo.com');
    await user.click(await screen.findByLabelText('Rol de ana@ejemplo.com en sitio-web'));
    await user.click(await screen.findByRole('option', { name: 'Aprobador' }));

    await waitFor(() => expect(screen.getByLabelText('Rol de ana@ejemplo.com en sitio-web')).toBeDisabled());

    resolvePost([{ userId: 'user-ana', email: 'ana@ejemplo.com', role: 'approver' }]);
    await waitFor(() => expect(screen.getByLabelText('Rol de ana@ejemplo.com en sitio-web')).not.toBeDisabled());
  });

  it('sin rol owner/admin de organización, el botón de invitar queda deshabilitado', async () => {
    mockOrg({ id: 'org-1', members: [] });
    mockOrgMemberRole('member');
    setupApiMocks();
    const user = userEvent.setup();
    renderWithQueryClient(<MembersPanel />);

    await user.type(await screen.findByLabelText('Correo electrónico'), 'nuevo@ejemplo.com');
    expect(screen.getByRole('button', { name: 'Invitar' })).toBeDisabled();
  });

  it('con rol admin de organización, invitar llama a authClient.organization.inviteMember con el email y la organización activa', async () => {
    mockOrg({ id: 'org-1', members: [] });
    mockOrgMemberRole('admin');
    setupApiMocks();
    vi.mocked(authClient.organization.inviteMember).mockResolvedValue({ error: null } as Awaited<
      ReturnType<typeof authClient.organization.inviteMember>
    >);
    const user = userEvent.setup();
    renderWithQueryClient(<MembersPanel />);

    await user.type(await screen.findByLabelText('Correo electrónico'), 'nuevo@ejemplo.com');
    await user.click(screen.getByRole('button', { name: 'Invitar' }));

    await waitFor(() =>
      expect(authClient.organization.inviteMember).toHaveBeenCalledWith({
        email: 'nuevo@ejemplo.com',
        role: 'member',
        organizationId: 'org-1',
      })
    );
  });

  it('se puede elegir el rol "Admin" al invitar, en vez del default "Miembro"', async () => {
    mockOrg({ id: 'org-1', members: [] });
    mockOrgMemberRole('admin');
    setupApiMocks();
    vi.mocked(authClient.organization.inviteMember).mockResolvedValue({ error: null } as Awaited<
      ReturnType<typeof authClient.organization.inviteMember>
    >);
    const user = userEvent.setup();
    renderWithQueryClient(<MembersPanel />);

    await user.type(await screen.findByLabelText('Correo electrónico'), 'admin-nuevo@ejemplo.com');
    await user.click(screen.getByLabelText('Rol'));
    await user.click(await screen.findByRole('option', { name: 'Administrador' }));
    await user.click(screen.getByRole('button', { name: 'Invitar' }));

    await waitFor(() =>
      expect(authClient.organization.inviteMember).toHaveBeenCalledWith({
        email: 'admin-nuevo@ejemplo.com',
        role: 'admin',
        organizationId: 'org-1',
      })
    );
  });
});
