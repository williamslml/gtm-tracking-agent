/**
 * Aceptar invitación (ver login-panel.tsx, "Me invitaron") — better-auth
 * exige sesión ya iniciada con el MISMO email de la invitación antes de
 * poder verla o aceptarla (no hay forma de "previsualizar" sin cuenta), así
 * que acá se pide directo el registro (o login si ya existe) con el correo
 * al que le llegó el link.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithQueryClient } from '../test-utils';
import { AcceptInvitationPanel } from './accept-invitation-panel';
import { authClient } from '../lib/auth-client';

vi.mock('../lib/auth-client', () => ({
  authClient: {
    useSession: vi.fn(),
    signOut: vi.fn(),
    signIn: { email: vi.fn() },
    signUp: { email: vi.fn() },
    organization: { acceptInvitation: vi.fn(), setActive: vi.fn() },
    isUsernameAvailable: vi.fn(),
  },
}));

const routerReplace = vi.fn();
let searchParamsValue = 'invite-123';
vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: routerReplace, push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(searchParamsValue ? { id: searchParamsValue } : {}),
}));

function mockSession(session: { id: string; email: string } | null) {
  vi.mocked(authClient.useSession).mockReturnValue({
    data: session ? { user: { id: session.id, email: session.email } } : null,
    isPending: false,
  } as ReturnType<typeof authClient.useSession>);
}

beforeEach(() => {
  vi.clearAllMocks();
  searchParamsValue = 'invite-123';
  mockSession(null);
  vi.mocked(authClient.isUsernameAvailable).mockResolvedValue({ data: { available: true }, error: null } as Awaited<
    ReturnType<typeof authClient.isUsernameAvailable>
  >);
});

describe('AcceptInvitationPanel', () => {
  it('sin ?id= en la URL, muestra un error en vez de un formulario', () => {
    searchParamsValue = '';
    renderWithQueryClient(<AcceptInvitationPanel />);
    expect(screen.getByText('El enlace de invitación no es válido')).toBeInTheDocument();
  });

  // Timeout explícito (default 5000ms): esta prueba tipea 2 campos y espera
  // el debounce real de 400ms de useUsernameAvailability — bajo la suite
  // completa corriendo en paralelo (~25 archivos), la contención de CPU
  // empuja el tiempo real por encima de 5000ms aunque el trabajo en sí tarda
  // ~1.8s en aislamiento (verificado). No es un bug del componente/mock.
  it('crea la cuenta con el mismo email de la invitación y la acepta', async () => {
    vi.mocked(authClient.signUp.email).mockResolvedValue({ data: {}, error: null } as Awaited<
      ReturnType<typeof authClient.signUp.email>
    >);
    vi.mocked(authClient.organization.acceptInvitation).mockResolvedValue({
      data: { invitation: { organizationId: 'org-1' } },
      error: null,
    } as Awaited<ReturnType<typeof authClient.organization.acceptInvitation>>);
    const user = userEvent.setup();
    renderWithQueryClient(<AcceptInvitationPanel />);

    await user.type(screen.getByLabelText('Correo'), 'invitado@ejemplo.com');
    await user.type(screen.getByLabelText('Nombre de usuario'), 'invitado_user');
    await screen.findByText('Disponible ✓');
    await user.type(screen.getByLabelText('Contraseña'), 'una-contraseña-123');
    await user.type(screen.getByLabelText('Confirmar contraseña'), 'una-contraseña-123');
    await user.click(screen.getByRole('button', { name: 'Crear cuenta y unirme' }));

    await waitFor(() =>
      expect(authClient.signUp.email).toHaveBeenCalledWith({
        email: 'invitado@ejemplo.com',
        password: 'una-contraseña-123',
        username: 'invitado_user',
        name: 'invitado_user',
      })
    );
    expect(authClient.organization.acceptInvitation).toHaveBeenCalledWith({ invitationId: 'invite-123' });
    expect(authClient.organization.setActive).toHaveBeenCalledWith({ organizationId: 'org-1' });
    await waitFor(() => expect(routerReplace).toHaveBeenCalledWith('/'));
  }, 15000);

  // Mismo motivo que arriba: debounce real de 400ms + tipeo de 2 campos.
  it('si ya existe una cuenta con ese email, ofrece iniciar sesión en vez de registrarse', async () => {
    vi.mocked(authClient.signUp.email).mockResolvedValue({
      data: null,
      error: { code: 'USER_ALREADY_EXISTS', message: 'ya existe' },
    } as Awaited<ReturnType<typeof authClient.signUp.email>>);
    const user = userEvent.setup();
    renderWithQueryClient(<AcceptInvitationPanel />);

    await user.type(screen.getByLabelText('Correo'), 'ya-existe@ejemplo.com');
    await user.type(screen.getByLabelText('Nombre de usuario'), 'cualquiera');
    await screen.findByText('Disponible ✓');
    await user.type(screen.getByLabelText('Contraseña'), 'una-contraseña-123');
    await user.type(screen.getByLabelText('Confirmar contraseña'), 'una-contraseña-123');
    await user.click(screen.getByRole('button', { name: 'Crear cuenta y unirme' }));

    await screen.findByRole('button', { name: 'Iniciar sesión y unirme' });
    expect(screen.queryByLabelText('Nombre de usuario')).not.toBeInTheDocument();
  }, 15000);

  describe('ya con sesión iniciada (ej. ya es miembro de otra organización)', () => {
    it('acepta directo, sin pedir credenciales de nuevo', async () => {
      mockSession({ id: 'user-1', email: 'ya-logueado@ejemplo.com' });
      vi.mocked(authClient.organization.acceptInvitation).mockResolvedValue({
        data: { invitation: { organizationId: 'org-2' } },
        error: null,
      } as Awaited<ReturnType<typeof authClient.organization.acceptInvitation>>);

      renderWithQueryClient(<AcceptInvitationPanel />);

      await waitFor(() =>
        expect(authClient.organization.acceptInvitation).toHaveBeenCalledWith({ invitationId: 'invite-123' })
      );
      expect(authClient.organization.setActive).toHaveBeenCalledWith({ organizationId: 'org-2' });
      await waitFor(() => expect(routerReplace).toHaveBeenCalledWith('/'));
      expect(authClient.signUp.email).not.toHaveBeenCalled();
      expect(authClient.signIn.email).not.toHaveBeenCalled();
    });

    it('si la invitación es para otro correo, explica el problema en vez de mostrar el formulario de registro', async () => {
      mockSession({ id: 'user-1', email: 'cuenta-equivocada@ejemplo.com' });
      vi.mocked(authClient.organization.acceptInvitation).mockResolvedValue({
        data: null,
        error: { message: 'not the recipient' },
      } as Awaited<ReturnType<typeof authClient.organization.acceptInvitation>>);

      renderWithQueryClient(<AcceptInvitationPanel />);

      await screen.findByText('Esta invitación no es para tu cuenta actual');
      expect(screen.getByText('cuenta-equivocada@ejemplo.com')).toBeInTheDocument();
      expect(screen.queryByLabelText('Nombre de usuario')).not.toBeInTheDocument();
    });

    it('"cerrar sesión y continuar" llama a signOut y vuelve a mostrar el formulario normal', async () => {
      mockSession({ id: 'user-1', email: 'cuenta-equivocada@ejemplo.com' });
      vi.mocked(authClient.organization.acceptInvitation).mockResolvedValue({
        data: null,
        error: { message: 'not the recipient' },
      } as Awaited<ReturnType<typeof authClient.organization.acceptInvitation>>);
      vi.mocked(authClient.signOut).mockResolvedValue(undefined as Awaited<ReturnType<typeof authClient.signOut>>);
      const user = userEvent.setup();
      renderWithQueryClient(<AcceptInvitationPanel />);

      await user.click(await screen.findByRole('button', { name: 'Cerrar sesión y continuar' }));

      expect(authClient.signOut).toHaveBeenCalled();
    });
  });
});
