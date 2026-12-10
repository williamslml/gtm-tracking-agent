/**
 * Login + registro (ver ARCHITECTURE.md, el magic link se reemplazó por
 * email+contraseña). Cubre: iniciar sesión con correo O username en el
 * mismo campo, y el registro (siempre organización nueva — aceptar una
 * invitación nunca pasa por acá, ver /accept-invitation, test aparte).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithQueryClient } from '../test-utils';
import { LoginPanel } from './login-panel';
import { api } from '../lib/api-client';
import { authClient } from '../lib/auth-client';

vi.mock('../lib/api-client', () => ({ api: { get: vi.fn(), post: vi.fn(), put: vi.fn() } }));
vi.mock('../lib/auth-client', () => ({
  authClient: {
    signIn: { email: vi.fn(), username: vi.fn(), social: vi.fn() },
    signUp: { email: vi.fn() },
    organization: { create: vi.fn(), setActive: vi.fn() },
    isUsernameAvailable: vi.fn(),
    useSession: vi.fn(),
  },
}));

const routerReplace = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: routerReplace, push: vi.fn() }) }));

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(api.get).mockResolvedValue({ google: false });
  vi.mocked(authClient.isUsernameAvailable).mockResolvedValue({ data: { available: true }, error: null } as Awaited<
    ReturnType<typeof authClient.isUsernameAvailable>
  >);
  // Sin sesión por default — la mayoría de los tests ejercitan el formulario
  // de login/registro, que solo se muestra sin sesión activa (ver el propio
  // redirect a "/" cuando SÍ hay una, probado aparte más abajo).
  vi.mocked(authClient.useSession).mockReturnValue({ data: null, isPending: false } as ReturnType<
    typeof authClient.useSession
  >);
});

describe('LoginPanel — ya logueado', () => {
  it('con una sesión activa, redirige a "/" en vez de mostrar el formulario', async () => {
    vi.mocked(authClient.useSession).mockReturnValue({
      data: { user: { id: 'user-1', email: 'vos@ejemplo.com' } },
      isPending: false,
    } as ReturnType<typeof authClient.useSession>);
    renderWithQueryClient(<LoginPanel />);

    await waitFor(() => expect(routerReplace).toHaveBeenCalledWith('/'));
    expect(screen.queryByLabelText('Correo o nombre de usuario')).not.toBeInTheDocument();
  });
});

describe('LoginPanel — Iniciar sesión', () => {
  it('con un valor que tiene "@", llama a signIn.email', async () => {
    vi.mocked(authClient.signIn.email).mockResolvedValue({ data: {}, error: null } as Awaited<
      ReturnType<typeof authClient.signIn.email>
    >);
    const user = userEvent.setup();
    renderWithQueryClient(<LoginPanel />);

    await user.type(screen.getByLabelText('Correo o nombre de usuario'), 'vos@ejemplo.com');
    await user.type(screen.getByLabelText('Contraseña'), 'una-contraseña-123');
    await user.click(screen.getByRole('button', { name: 'Iniciar sesión' }));

    await waitFor(() =>
      expect(authClient.signIn.email).toHaveBeenCalledWith({
        email: 'vos@ejemplo.com',
        password: 'una-contraseña-123',
        rememberMe: true,
      })
    );
    expect(authClient.signIn.username).not.toHaveBeenCalled();
    await waitFor(() => expect(routerReplace).toHaveBeenCalledWith('/'));
  });

  it('con un valor sin "@", llama a signIn.username', async () => {
    vi.mocked(authClient.signIn.username).mockResolvedValue({ data: {}, error: null } as Awaited<
      ReturnType<typeof authClient.signIn.username>
    >);
    const user = userEvent.setup();
    renderWithQueryClient(<LoginPanel />);

    await user.type(screen.getByLabelText('Correo o nombre de usuario'), 'mi_usuario');
    await user.type(screen.getByLabelText('Contraseña'), 'una-contraseña-123');
    await user.click(screen.getByRole('button', { name: 'Iniciar sesión' }));

    await waitFor(() =>
      expect(authClient.signIn.username).toHaveBeenCalledWith({
        username: 'mi_usuario',
        password: 'una-contraseña-123',
        rememberMe: true,
      })
    );
    expect(authClient.signIn.email).not.toHaveBeenCalled();
  });

  it('destildando "mantener la sesión", pasa rememberMe: false', async () => {
    vi.mocked(authClient.signIn.email).mockResolvedValue({ data: {}, error: null } as Awaited<
      ReturnType<typeof authClient.signIn.email>
    >);
    const user = userEvent.setup();
    renderWithQueryClient(<LoginPanel />);

    await user.type(screen.getByLabelText('Correo o nombre de usuario'), 'vos@ejemplo.com');
    await user.type(screen.getByLabelText('Contraseña'), 'una-contraseña-123');
    await user.click(screen.getByLabelText('Mantener la sesión iniciada en este equipo'));
    await user.click(screen.getByRole('button', { name: 'Iniciar sesión' }));

    await waitFor(() =>
      expect(authClient.signIn.email).toHaveBeenCalledWith({
        email: 'vos@ejemplo.com',
        password: 'una-contraseña-123',
        rememberMe: false,
      })
    );
  });

  it('el botón de Google solo aparece si el backend confirma que está configurado', async () => {
    vi.mocked(api.get).mockResolvedValue({ google: true });
    renderWithQueryClient(<LoginPanel />);
    expect(await screen.findByRole('button', { name: 'Continuar con Google' })).toBeInTheDocument();
  });
});

describe('LoginPanel — Registrarme', () => {
  it('avisa que aceptar una invitación no pasa por acá, y siempre pide organización', async () => {
    const user = userEvent.setup();
    renderWithQueryClient(<LoginPanel />);

    await user.click(screen.getByRole('tab', { name: 'Registrarme' }));

    expect(screen.getByText(/¿Te invitaron a una organización\?/)).toBeInTheDocument();
    expect(screen.getByLabelText('Nombre de usuario')).toBeInTheDocument();
    expect(screen.getByLabelText('Nombre de la organización')).toBeInTheDocument();
  });

  it('crea la cuenta, la organización, la activa y redirige', async () => {
    vi.mocked(authClient.signUp.email).mockResolvedValue({ data: {}, error: null } as Awaited<
      ReturnType<typeof authClient.signUp.email>
    >);
    vi.mocked(authClient.organization.create).mockResolvedValue({ data: { id: 'org-1' }, error: null } as Awaited<
      ReturnType<typeof authClient.organization.create>
    >);
    const user = userEvent.setup();
    renderWithQueryClient(<LoginPanel />);

    await user.click(screen.getByRole('tab', { name: 'Registrarme' }));
    await user.type(screen.getByLabelText('Correo'), 'nueva@ejemplo.com');
    await user.type(screen.getByLabelText('Nombre de usuario'), 'nuevo_usuario');
    await screen.findByText('Disponible ✓');
    await user.type(screen.getByLabelText('Contraseña'), 'una-contraseña-123');
    await user.type(screen.getByLabelText('Confirmar'), 'una-contraseña-123');
    await user.type(screen.getByLabelText('Nombre de la organización'), 'Mi empresa');
    await user.click(screen.getByRole('button', { name: 'Crear cuenta' }));

    await waitFor(() =>
      expect(authClient.signUp.email).toHaveBeenCalledWith({
        email: 'nueva@ejemplo.com',
        password: 'una-contraseña-123',
        username: 'nuevo_usuario',
        name: 'nuevo_usuario',
      })
    );
    expect(authClient.organization.create).toHaveBeenCalledWith(expect.objectContaining({ name: 'Mi empresa' }));
    expect(authClient.organization.setActive).toHaveBeenCalledWith({ organizationId: 'org-1' });
    await waitFor(() => expect(routerReplace).toHaveBeenCalledWith('/'));
  });

  it('no deja enviar si el nombre de usuario ya está en uso', async () => {
    vi.mocked(authClient.isUsernameAvailable).mockResolvedValue({ data: { available: false }, error: null } as Awaited<
      ReturnType<typeof authClient.isUsernameAvailable>
    >);
    const user = userEvent.setup();
    renderWithQueryClient(<LoginPanel />);

    await user.click(screen.getByRole('tab', { name: 'Registrarme' }));
    await user.type(screen.getByLabelText('Correo'), 'nueva@ejemplo.com');
    await user.type(screen.getByLabelText('Nombre de usuario'), 'ya_existe');
    await screen.findByText('Ya está en uso');
    await user.type(screen.getByLabelText('Contraseña'), 'una-contraseña-123');
    await user.type(screen.getByLabelText('Confirmar'), 'una-contraseña-123');
    await user.type(screen.getByLabelText('Nombre de la organización'), 'Mi empresa');

    expect(screen.getByRole('button', { name: 'Crear cuenta' })).toBeDisabled();
    expect(authClient.signUp.email).not.toHaveBeenCalled();
  });

  it('si el correo ya tiene cuenta, cambia a Iniciar sesión con el correo precargado', async () => {
    vi.mocked(authClient.signUp.email).mockResolvedValue({
      data: null,
      error: { code: 'USER_ALREADY_EXISTS', message: 'User already exists' },
    } as Awaited<ReturnType<typeof authClient.signUp.email>>);
    const user = userEvent.setup();
    renderWithQueryClient(<LoginPanel />);

    await user.click(screen.getByRole('tab', { name: 'Registrarme' }));
    await user.type(screen.getByLabelText('Correo'), 'existente@ejemplo.com');
    await user.type(screen.getByLabelText('Nombre de usuario'), 'nuevo_usuario');
    await screen.findByText('Disponible ✓');
    await user.type(screen.getByLabelText('Contraseña'), 'una-contraseña-123');
    await user.type(screen.getByLabelText('Confirmar'), 'una-contraseña-123');
    await user.type(screen.getByLabelText('Nombre de la organización'), 'Mi empresa');
    await user.click(screen.getByRole('button', { name: 'Crear cuenta' }));

    expect(await screen.findByLabelText('Correo o nombre de usuario')).toHaveValue('existente@ejemplo.com');
    expect(authClient.organization.create).not.toHaveBeenCalled();
  });
});
