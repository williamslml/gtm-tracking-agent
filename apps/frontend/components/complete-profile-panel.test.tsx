/**
 * Completar perfil tras el primer login por Google — si ya tiene
 * organización activa, redirige sola a "/" sin pedir nada de nuevo (pedido
 * del usuario: "cuando ya es un usuario creado no es necesario").
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithQueryClient } from '../test-utils';
import { CompleteProfilePanel } from './complete-profile-panel';
import { api } from '../lib/api-client';
import { authClient } from '../lib/auth-client';
import { toast } from 'sonner';

vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() } }));
vi.mock('../lib/api-client', () => ({ api: { get: vi.fn(), post: vi.fn(), put: vi.fn() } }));
vi.mock('../lib/auth-client', () => ({
  authClient: {
    useSession: vi.fn(),
    useActiveOrganization: vi.fn(),
    useListOrganizations: vi.fn(),
    updateUser: vi.fn(),
    organization: { create: vi.fn(), setActive: vi.fn() },
    isUsernameAvailable: vi.fn(),
  },
}));

const routerReplace = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: routerReplace, push: vi.fn() }) }));

function mockSession(hasSession: boolean) {
  vi.mocked(authClient.useSession).mockReturnValue({
    data: hasSession ? { user: { id: 'user-1', email: 'google-user@ejemplo.com' } } : null,
    isPending: false,
  } as ReturnType<typeof authClient.useSession>);
}

/** Organizaciones a las que pertenece (activa o no) — ver el comentario en complete-profile-panel.tsx sobre por qué NO alcanza con mirar solo la activa. */
function mockOrganizations(orgs: { id: string }[]) {
  vi.mocked(authClient.useListOrganizations).mockReturnValue({ data: orgs, isPending: false } as ReturnType<
    typeof authClient.useListOrganizations
  >);
  vi.mocked(authClient.useActiveOrganization).mockReturnValue({ data: null, isPending: false } as ReturnType<
    typeof authClient.useActiveOrganization
  >);
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(authClient.isUsernameAvailable).mockResolvedValue({ data: { available: true }, error: null } as Awaited<
    ReturnType<typeof authClient.isUsernameAvailable>
  >);
});

describe('CompleteProfilePanel', () => {
  it('si ya tiene organización activa, avisa y redirige a "/" sin pedir nada', () => {
    mockSession(true);
    mockOrganizations([{ id: 'org-1' }]);
    renderWithQueryClient(<CompleteProfilePanel />);
    expect(routerReplace).toHaveBeenCalledWith('/');
    expect(toast.info).toHaveBeenCalledWith(expect.stringContaining('Ya tenías una cuenta'));
  });

  it('bug real: ya pertenece a una organización pero ninguna está marcada como activa todavía (Better Auth no la persiste entre logins) — igual redirige a "/", nunca pide completar perfil de nuevo', () => {
    mockSession(true);
    vi.mocked(authClient.useListOrganizations).mockReturnValue({
      data: [{ id: 'org-1' }],
      isPending: false,
    } as ReturnType<typeof authClient.useListOrganizations>);
    vi.mocked(authClient.useActiveOrganization).mockReturnValue({ data: null, isPending: false } as ReturnType<
      typeof authClient.useActiveOrganization
    >);
    renderWithQueryClient(<CompleteProfilePanel />);

    expect(routerReplace).toHaveBeenCalledWith('/');
    expect(screen.queryByLabelText('Nombre de usuario')).not.toBeInTheDocument();
  });

  it('sin sesión, redirige a /login', () => {
    mockSession(false);
    mockOrganizations([]);
    renderWithQueryClient(<CompleteProfilePanel />);
    expect(routerReplace).toHaveBeenCalledWith('/login');
  });

  // Timeout explícito (default 5000ms): tipea 4 campos y espera el debounce
  // real de 400ms de useUsernameAvailability — bajo la suite completa
  // corriendo en paralelo, la contención de CPU empuja el tiempo real por
  // encima de 5000ms aunque el trabajo en sí tarda ~2s en aislamiento
  // (verificado). No es un bug del componente/mock.
  it('con sesión y sin ninguna organización, completa el perfil: setea contraseña, username y crea la organización', async () => {
    mockSession(true);
    mockOrganizations([]);
    vi.mocked(api.post).mockResolvedValue({ ok: true });
    vi.mocked(authClient.updateUser).mockResolvedValue({ data: {}, error: null } as Awaited<
      ReturnType<typeof authClient.updateUser>
    >);
    vi.mocked(authClient.organization.create).mockResolvedValue({ data: { id: 'org-nueva' }, error: null } as Awaited<
      ReturnType<typeof authClient.organization.create>
    >);
    const user = userEvent.setup();
    renderWithQueryClient(<CompleteProfilePanel />);

    await user.type(screen.getByLabelText('Nombre de usuario'), 'usuario_google');
    await screen.findByText('Disponible ✓');
    await user.type(screen.getByLabelText('Contraseña'), 'una-contraseña-123');
    await user.type(screen.getByLabelText('Confirmar'), 'una-contraseña-123');
    await user.type(screen.getByLabelText('Nombre de la organización'), 'Mi empresa');
    await user.click(screen.getByRole('button', { name: 'Terminar' }));

    await waitFor(() =>
      expect(api.post).toHaveBeenCalledWith('/auth-extra/set-password', { newPassword: 'una-contraseña-123' })
    );
    expect(authClient.updateUser).toHaveBeenCalledWith({
      username: 'usuario_google',
      displayUsername: 'usuario_google',
    });
    expect(authClient.organization.create).toHaveBeenCalledWith(expect.objectContaining({ name: 'Mi empresa' }));
    expect(authClient.organization.setActive).toHaveBeenCalledWith({ organizationId: 'org-nueva' });
    await waitFor(() => expect(routerReplace).toHaveBeenCalledWith('/'));
  }, 15000);

  it('avisa que aceptar una invitación no pasa por acá', () => {
    mockSession(true);
    mockOrganizations([]);
    renderWithQueryClient(<CompleteProfilePanel />);

    expect(screen.getByText(/¿Te invitaron a una organización\?/)).toBeInTheDocument();
    expect(screen.getByLabelText('Nombre de usuario')).toBeInTheDocument();
  });
});
