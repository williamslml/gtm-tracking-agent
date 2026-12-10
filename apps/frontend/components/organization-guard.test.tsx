/**
 * Un usuario puede pertenecer a varias organizaciones — al iniciar sesión
 * (no al registrarse) la sesión nueva arranca sin ninguna activa marcada.
 * Este guard distingue eso de "no pertenece a ninguna organización todavía"
 * (gap real encontrado en esta misma sesión de trabajo, ver
 * ARCHITECTURE.md 13.4): antes mandaba a cualquiera sin organización activa
 * a /complete-profile, incluso a alguien con varias que solo no había
 * elegido con cuál trabajar hoy.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithQueryClient } from '../test-utils';
import { OrganizationGuard } from './organization-guard';
import { authClient } from '../lib/auth-client';
import { useMyOrganizationRoles } from '../hooks/use-my-organization-roles';
import type { OrganizationRole } from '../hooks/use-my-organization-roles';

vi.mock('../lib/auth-client', () => ({
  authClient: {
    useListOrganizations: vi.fn(),
    useActiveOrganization: vi.fn(),
    organization: { setActive: vi.fn() },
  },
}));

vi.mock('../hooks/use-my-organization-roles', () => ({
  useMyOrganizationRoles: vi.fn(),
}));

const routerReplace = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: routerReplace, push: vi.fn() }) }));

function mockOrgs(organizations: { id: string; name: string }[], active: { id: string; name: string } | null) {
  vi.mocked(authClient.useListOrganizations).mockReturnValue({
    data: organizations,
    isPending: false,
  } as unknown as ReturnType<typeof authClient.useListOrganizations>);
  vi.mocked(authClient.useActiveOrganization).mockReturnValue({
    data: active,
    isPending: false,
  } as unknown as ReturnType<typeof authClient.useActiveOrganization>);
}

function mockRoles(rolesByOrgId: Map<string, OrganizationRole> = new Map()) {
  vi.mocked(useMyOrganizationRoles).mockReturnValue({ rolesByOrgId });
}

beforeEach(() => {
  vi.clearAllMocks();
  mockRoles();
});

describe('OrganizationGuard', () => {
  it('con organización activa, muestra los hijos sin redirigir ni preguntar nada', () => {
    mockOrgs([{ id: 'org-1', name: 'Org 1' }], { id: 'org-1', name: 'Org 1' });

    renderWithQueryClient(
      <OrganizationGuard>
        <p>Contenido protegido</p>
      </OrganizationGuard>
    );

    expect(screen.getByText('Contenido protegido')).toBeInTheDocument();
    expect(routerReplace).not.toHaveBeenCalled();
  });

  it('con exactamente 1 organización y ninguna activa (recién logueado), la activa sola', () => {
    mockOrgs([{ id: 'org-1', name: 'Org 1' }], null);

    renderWithQueryClient(
      <OrganizationGuard>
        <p>Contenido protegido</p>
      </OrganizationGuard>
    );

    expect(authClient.organization.setActive).toHaveBeenCalledWith({ organizationId: 'org-1' });
    expect(routerReplace).not.toHaveBeenCalled();
  });

  it('con 2+ organizaciones y ninguna activa, pregunta con cuál trabajar en vez de mandar a /complete-profile', async () => {
    mockOrgs(
      [
        { id: 'org-1', name: 'Mi empresa' },
        { id: 'org-2', name: 'Otra organización' },
      ],
      null
    );
    const user = userEvent.setup();

    renderWithQueryClient(
      <OrganizationGuard>
        <p>Contenido protegido</p>
      </OrganizationGuard>
    );

    expect(screen.getByText('¿Con qué organización quieres trabajar?')).toBeInTheDocument();
    expect(routerReplace).not.toHaveBeenCalled();
    expect(screen.queryByText('Contenido protegido')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Otra organización' }));
    expect(authClient.organization.setActive).toHaveBeenCalledWith({ organizationId: 'org-2' });
  });

  it('en el selector de 2+ organizaciones, muestra el rol del usuario en cada una', () => {
    mockOrgs(
      [
        { id: 'org-1', name: 'Mi empresa' },
        { id: 'org-2', name: 'Otra organización' },
      ],
      null
    );
    mockRoles(
      new Map([
        ['org-1', 'owner'],
        ['org-2', 'member'],
      ])
    );

    renderWithQueryClient(
      <OrganizationGuard>
        <p>Contenido protegido</p>
      </OrganizationGuard>
    );

    expect(screen.getByRole('button', { name: /Mi empresa/ })).toHaveTextContent('Propietario');
    expect(screen.getByRole('button', { name: /Otra organización/ })).toHaveTextContent('Integrante');
  });

  it('sin ninguna organización, redirige a /complete-profile (usuario nuevo de verdad)', () => {
    mockOrgs([], null);

    renderWithQueryClient(
      <OrganizationGuard>
        <p>Contenido protegido</p>
      </OrganizationGuard>
    );

    expect(routerReplace).toHaveBeenCalledWith('/complete-profile');
    expect(screen.queryByText('Contenido protegido')).not.toBeInTheDocument();
  });
});
