/**
 * Pantalla de cuenta personal (`/account`): datos propios de la cuenta
 * (use-current-user.ts), organizaciones y roles (use-active-organization.ts/
 * use-my-organization-roles.ts), roles por propiedad (use-my-property-role.ts),
 * cambio de contraseña (authClient.changePassword), y la cuenta de Google del
 * login (use-google-account-link.ts) — separada de la conexión de GTM de la
 * organización, que vive en Ajustes.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithQueryClient } from '../test-utils';
import { AccountPanel } from './account-panel';
import { api } from '../lib/api-client';
import { authClient } from '../lib/auth-client';
import { useDemoMode } from '../hooks/use-demo-mode';
import { toast } from 'sonner';
import type { GtmProperty } from '../lib/types';

vi.mock('sonner', () => ({
  toast: { error: vi.fn(), success: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));
vi.mock('../lib/api-client', () => ({ api: { get: vi.fn(), post: vi.fn() } }));
vi.mock('../hooks/use-demo-mode', () => ({ useDemoMode: vi.fn() }));
vi.mock('../lib/auth-client', () => ({
  authClient: {
    useSession: vi.fn(),
    useListOrganizations: vi.fn(),
    useActiveOrganization: vi.fn(),
    changePassword: vi.fn(),
    updateUser: vi.fn(),
    isUsernameAvailable: vi.fn(),
    changeEmail: vi.fn(),
  },
}));

const GOOGLE_ACCOUNT_PATH = '/auth-extra/google-account';

interface ApiGetOverrides {
  googleAccount?: unknown;
  orgRoles?: unknown;
  properties?: GtmProperty[];
}

/**
 * `api.get` se llama con rutas distintas para cada hook del panel
 * (cuenta de Google, roles de organización, propiedades, rol por
 * propiedad) — un solo `mockResolvedValue` respondería lo mismo para
 * todas, así que acá se despacha por ruta.
 */
function mockApiGet(overrides: ApiGetOverrides = {}) {
  vi.mocked(api.get).mockImplementation((path: unknown) => {
    const url = String(path);
    if (url === GOOGLE_ACCOUNT_PATH) return Promise.resolve(overrides.googleAccount ?? { connected: false });
    if (url === '/organizations/my-roles') return Promise.resolve(overrides.orgRoles ?? []);
    if (url === '/properties') return Promise.resolve(overrides.properties ?? []);
    if (url.includes('/my-role')) return Promise.resolve({ role: null });
    return Promise.resolve(undefined);
  });
}

// Correo distinto del que usan los tests de la cuenta de Google vinculada
// (ana@ejemplo.com) — evita que ambos textos colisionen en la misma pantalla.
function mockSession() {
  vi.mocked(authClient.useSession).mockReturnValue({
    data: { user: { id: 'u1', email: 'usuario@empresa.com', name: 'Usuaria Real', username: 'usuariareal' } },
    isPending: false,
  } as ReturnType<typeof authClient.useSession>);
}

function mockOrganizations(
  organizations: { id: string; name: string }[] = [],
  active: { id: string; name: string } | null = null
) {
  vi.mocked(authClient.useListOrganizations).mockReturnValue({
    data: organizations,
    isPending: false,
  } as ReturnType<typeof authClient.useListOrganizations>);
  vi.mocked(authClient.useActiveOrganization).mockReturnValue({
    data: active,
    isPending: false,
  } as ReturnType<typeof authClient.useActiveOrganization>);
}

function mockDemoMode(isDemoMode = false) {
  vi.mocked(useDemoMode).mockReturnValue({ isDemoMode, setDemoMode: vi.fn(), canUseDemoMode: true });
}

beforeEach(() => {
  vi.clearAllMocks();
  mockSession();
  mockOrganizations();
  mockApiGet();
  mockDemoMode();
});

describe('AccountPanel', () => {
  it('muestra el nombre, usuario y correo de la cuenta como valores de solo lectura, con su lápiz al lado', async () => {
    renderWithQueryClient(<AccountPanel />);

    expect(await screen.findByText('Usuaria Real')).toBeInTheDocument();
    expect(screen.getByText('usuariareal')).toBeInTheDocument();
    expect(screen.getByText('usuario@empresa.com')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Editar nombre' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Editar usuario' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Editar correo' })).toBeInTheDocument();
    // Ningún diálogo abierto de entrada.
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  describe('editar nombre (diálogo)', () => {
    it('clickear el lápiz abre el diálogo con el nombre actual precargado', async () => {
      const user = userEvent.setup();
      renderWithQueryClient(<AccountPanel />);
      await screen.findByText('Usuaria Real');

      await user.click(screen.getByRole('button', { name: 'Editar nombre' }));

      const dialog = await screen.findByRole('dialog');
      expect(within(dialog).getByLabelText('Nombre')).toHaveValue('Usuaria Real');
      expect(within(dialog).getByRole('button', { name: 'Guardar' })).toBeDisabled();
    });

    it('cambiar el nombre habilita "Guardar" y al guardar llama a authClient.updateUser, muestra un toast y cierra el diálogo', async () => {
      vi.mocked(authClient.updateUser).mockResolvedValue({ data: {}, error: null } as Awaited<
        ReturnType<typeof authClient.updateUser>
      >);
      const user = userEvent.setup();
      renderWithQueryClient(<AccountPanel />);
      await screen.findByText('Usuaria Real');

      await user.click(screen.getByRole('button', { name: 'Editar nombre' }));
      const dialog = await screen.findByRole('dialog');
      await user.clear(within(dialog).getByLabelText('Nombre'));
      await user.type(within(dialog).getByLabelText('Nombre'), '  Nombre Nuevo  ');
      await user.click(within(dialog).getByRole('button', { name: 'Guardar' }));

      await waitFor(() => expect(authClient.updateUser).toHaveBeenCalledWith({ name: 'Nombre Nuevo' }));
      expect(toast.success).toHaveBeenCalledWith('Se actualizó tu nombre.');
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });

    it('si Better Auth rechaza el guardado, muestra el error real y deja el diálogo abierto', async () => {
      vi.mocked(authClient.updateUser).mockResolvedValue({
        data: null,
        error: { message: 'No se pudo actualizar el nombre' },
      } as Awaited<ReturnType<typeof authClient.updateUser>>);
      const user = userEvent.setup();
      renderWithQueryClient(<AccountPanel />);
      await screen.findByText('Usuaria Real');

      await user.click(screen.getByRole('button', { name: 'Editar nombre' }));
      const dialog = await screen.findByRole('dialog');
      await user.clear(within(dialog).getByLabelText('Nombre'));
      await user.type(within(dialog).getByLabelText('Nombre'), 'Nombre Nuevo');
      await user.click(within(dialog).getByRole('button', { name: 'Guardar' }));

      await waitFor(() => expect(toast.error).toHaveBeenCalledWith('No se pudo actualizar el nombre'));
      expect(screen.getByRole('dialog')).toBeInTheDocument();
    });

    it('cerrar el diálogo sin guardar no llama a la API', async () => {
      const user = userEvent.setup();
      renderWithQueryClient(<AccountPanel />);
      await screen.findByText('Usuaria Real');

      await user.click(screen.getByRole('button', { name: 'Editar nombre' }));
      await screen.findByRole('dialog');
      await user.keyboard('{Escape}');

      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      expect(authClient.updateUser).not.toHaveBeenCalled();
    });
  });

  describe('editar usuario (diálogo, valida disponibilidad en tiempo real)', () => {
    it('clickear el lápiz abre el diálogo con "Guardar" deshabilitado hasta que cambie', async () => {
      const user = userEvent.setup();
      renderWithQueryClient(<AccountPanel />);
      await screen.findByText('Usuaria Real');

      await user.click(screen.getByRole('button', { name: 'Editar usuario' }));

      const dialog = await screen.findByRole('dialog');
      expect(within(dialog).getByLabelText('Usuario')).toHaveValue('usuariareal');
      expect(within(dialog).getByRole('button', { name: 'Guardar' })).toBeDisabled();
    });

    it('un usuario disponible habilita "Guardar"', async () => {
      vi.mocked(authClient.isUsernameAvailable).mockResolvedValue({ data: { available: true }, error: null } as Awaited<
        ReturnType<typeof authClient.isUsernameAvailable>
      >);
      const user = userEvent.setup();
      renderWithQueryClient(<AccountPanel />);
      await screen.findByText('Usuaria Real');

      await user.click(screen.getByRole('button', { name: 'Editar usuario' }));
      const dialog = await screen.findByRole('dialog');
      await user.clear(within(dialog).getByLabelText('Usuario'));
      await user.type(within(dialog).getByLabelText('Usuario'), 'nuevousuario');

      await waitFor(() => expect(authClient.isUsernameAvailable).toHaveBeenCalledWith({ username: 'nuevousuario' }));
      expect(await within(dialog).findByText('Usuario disponible.')).toBeInTheDocument();
      expect(within(dialog).getByRole('button', { name: 'Guardar' })).not.toBeDisabled();
    });

    it('un usuario ya tomado deja "Guardar" deshabilitado y avisa', async () => {
      vi.mocked(authClient.isUsernameAvailable).mockResolvedValue({ data: { available: false }, error: null } as Awaited<
        ReturnType<typeof authClient.isUsernameAvailable>
      >);
      const user = userEvent.setup();
      renderWithQueryClient(<AccountPanel />);
      await screen.findByText('Usuaria Real');

      await user.click(screen.getByRole('button', { name: 'Editar usuario' }));
      const dialog = await screen.findByRole('dialog');
      await user.clear(within(dialog).getByLabelText('Usuario'));
      await user.type(within(dialog).getByLabelText('Usuario'), 'usuariotomado');

      expect(await within(dialog).findByText('Ese usuario ya está en uso.')).toBeInTheDocument();
      expect(within(dialog).getByRole('button', { name: 'Guardar' })).toBeDisabled();
    });

    it('guardar llama a authClient.updateUser con el valor recortado, muestra un toast y cierra el diálogo', async () => {
      vi.mocked(authClient.isUsernameAvailable).mockResolvedValue({ data: { available: true }, error: null } as Awaited<
        ReturnType<typeof authClient.isUsernameAvailable>
      >);
      vi.mocked(authClient.updateUser).mockResolvedValue({ data: {}, error: null } as Awaited<
        ReturnType<typeof authClient.updateUser>
      >);
      const user = userEvent.setup();
      renderWithQueryClient(<AccountPanel />);
      await screen.findByText('Usuaria Real');

      await user.click(screen.getByRole('button', { name: 'Editar usuario' }));
      const dialog = await screen.findByRole('dialog');
      await user.clear(within(dialog).getByLabelText('Usuario'));
      await user.type(within(dialog).getByLabelText('Usuario'), '  nuevousuario  ');
      await within(dialog).findByText('Usuario disponible.');
      await user.click(within(dialog).getByRole('button', { name: 'Guardar' }));

      await waitFor(() => expect(authClient.updateUser).toHaveBeenCalledWith({ username: 'nuevousuario' }));
      expect(toast.success).toHaveBeenCalledWith('Se actualizó tu usuario.');
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
  });

  describe('editar correo (diálogo, pide confirmación desde el correo nuevo)', () => {
    it('clickear el lápiz abre el diálogo con "Enviar confirmación" deshabilitado', async () => {
      const user = userEvent.setup();
      renderWithQueryClient(<AccountPanel />);
      await screen.findByText('Usuaria Real');

      await user.click(screen.getByRole('button', { name: 'Editar correo' }));

      const dialog = await screen.findByRole('dialog');
      expect(within(dialog).getByLabelText('Correo')).toHaveValue('usuario@empresa.com');
      expect(within(dialog).getByRole('button', { name: 'Enviar confirmación' })).toBeDisabled();
    });

    it('un correo inválido avisa y deja el botón deshabilitado', async () => {
      const user = userEvent.setup();
      renderWithQueryClient(<AccountPanel />);
      await screen.findByText('Usuaria Real');

      await user.click(screen.getByRole('button', { name: 'Editar correo' }));
      const dialog = await screen.findByRole('dialog');
      await user.clear(within(dialog).getByLabelText('Correo'));
      await user.type(within(dialog).getByLabelText('Correo'), 'no-es-un-correo');

      expect(within(dialog).getByText('Escribe un correo válido.')).toBeInTheDocument();
      expect(within(dialog).getByRole('button', { name: 'Enviar confirmación' })).toBeDisabled();
    });

    it('pedir el cambio llama a authClient.changeEmail, muestra un toast y cierra el diálogo', async () => {
      vi.mocked(authClient.changeEmail).mockResolvedValue({ data: {}, error: null } as Awaited<
        ReturnType<typeof authClient.changeEmail>
      >);
      const user = userEvent.setup();
      renderWithQueryClient(<AccountPanel />);
      await screen.findByText('Usuaria Real');

      await user.click(screen.getByRole('button', { name: 'Editar correo' }));
      const dialog = await screen.findByRole('dialog');
      await user.clear(within(dialog).getByLabelText('Correo'));
      await user.type(within(dialog).getByLabelText('Correo'), 'nuevo@empresa.com');
      await user.click(within(dialog).getByRole('button', { name: 'Enviar confirmación' }));

      await waitFor(() =>
        expect(authClient.changeEmail).toHaveBeenCalledWith({ newEmail: 'nuevo@empresa.com', callbackURL: '/account' })
      );
      expect(toast.success).toHaveBeenCalledWith(
        'Te enviamos un enlace de confirmación a nuevo@empresa.com. El correo cambia cuando lo confirmes desde ese enlace.'
      );
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      // El correo mostrado en la fila sigue siendo el real hasta confirmar.
      expect(screen.getByText('usuario@empresa.com')).toBeInTheDocument();
    });

    it('si Better Auth rechaza el pedido, muestra el error real y deja el diálogo abierto', async () => {
      vi.mocked(authClient.changeEmail).mockResolvedValue({
        data: null,
        error: { message: 'Ese correo ya está en uso' },
      } as Awaited<ReturnType<typeof authClient.changeEmail>>);
      const user = userEvent.setup();
      renderWithQueryClient(<AccountPanel />);
      await screen.findByText('Usuaria Real');

      await user.click(screen.getByRole('button', { name: 'Editar correo' }));
      const dialog = await screen.findByRole('dialog');
      await user.clear(within(dialog).getByLabelText('Correo'));
      await user.type(within(dialog).getByLabelText('Correo'), 'nuevo@empresa.com');
      await user.click(within(dialog).getByRole('button', { name: 'Enviar confirmación' }));

      await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Ese correo ya está en uso'));
      expect(screen.getByRole('dialog')).toBeInTheDocument();
    });
  });

  describe('modo sandbox: Nombre/Usuario/Correo/Contraseña van directo por Better Auth, nunca por el router demo', () => {
    it('deshabilita "Guardar" en el diálogo de nombre, con el motivo en el título', async () => {
      mockDemoMode(true);
      const user = userEvent.setup();
      renderWithQueryClient(<AccountPanel />);
      await screen.findByText('Usuaria Real');

      await user.click(screen.getByRole('button', { name: 'Editar nombre' }));
      const dialog = await screen.findByRole('dialog');
      await user.clear(within(dialog).getByLabelText('Nombre'));
      await user.type(within(dialog).getByLabelText('Nombre'), 'Nombre Nuevo');

      const submit = within(dialog).getByRole('button', { name: 'Guardar' });
      expect(submit).toBeDisabled();
      expect(submit).toHaveAttribute('title', 'No disponible en el modo demo');
    });

    it('deshabilita "Guardar" en el diálogo de usuario, incluso con un nombre disponible', async () => {
      mockDemoMode(true);
      vi.mocked(authClient.isUsernameAvailable).mockResolvedValue({ data: { available: true }, error: null } as Awaited<
        ReturnType<typeof authClient.isUsernameAvailable>
      >);
      const user = userEvent.setup();
      renderWithQueryClient(<AccountPanel />);
      await screen.findByText('Usuaria Real');

      await user.click(screen.getByRole('button', { name: 'Editar usuario' }));
      const dialog = await screen.findByRole('dialog');
      await user.clear(within(dialog).getByLabelText('Usuario'));
      await user.type(within(dialog).getByLabelText('Usuario'), 'nuevousuario');
      await within(dialog).findByText('Usuario disponible.');

      const submit = within(dialog).getByRole('button', { name: 'Guardar' });
      expect(submit).toBeDisabled();
      expect(submit).toHaveAttribute('title', 'No disponible en el modo demo');
    });

    it('deshabilita "Enviar confirmación" en el diálogo de correo', async () => {
      mockDemoMode(true);
      const user = userEvent.setup();
      renderWithQueryClient(<AccountPanel />);
      await screen.findByText('Usuaria Real');

      await user.click(screen.getByRole('button', { name: 'Editar correo' }));
      const dialog = await screen.findByRole('dialog');
      await user.clear(within(dialog).getByLabelText('Correo'));
      await user.type(within(dialog).getByLabelText('Correo'), 'nuevo@empresa.com');

      const submit = within(dialog).getByRole('button', { name: 'Enviar confirmación' });
      expect(submit).toBeDisabled();
      expect(submit).toHaveAttribute('title', 'No disponible en el modo demo');
    });

    it('deshabilita "Guardar contraseña" con los 3 campos completos', async () => {
      mockDemoMode(true);
      const user = userEvent.setup();
      renderWithQueryClient(<AccountPanel />);
      await screen.findByText('Usuaria Real');

      await user.click(screen.getByRole('button', { name: 'Cambiar contraseña' }));
      const dialog = await screen.findByRole('dialog');
      await user.type(within(dialog).getByLabelText('Contraseña actual'), 'actual123');
      await user.type(within(dialog).getByLabelText('Contraseña nueva'), 'nuevaClave123');
      await user.type(within(dialog).getByLabelText('Confirmar contraseña nueva'), 'nuevaClave123');

      const submit = within(dialog).getByRole('button', { name: 'Guardar contraseña' });
      expect(submit).toBeDisabled();
      expect(submit).toHaveAttribute('title', 'No disponible en el modo demo');
    });
  });

  it('sin organizaciones, avisa que no pertenece a ninguna', async () => {
    renderWithQueryClient(<AccountPanel />);

    expect(await screen.findByText('Todavía no perteneces a ninguna organización.')).toBeInTheDocument();
  });

  it('lista las organizaciones con el rol real y marca la activa', async () => {
    mockOrganizations(
      [
        { id: 'org-1', name: 'Rotoplas' },
        { id: 'org-2', name: 'Otra empresa' },
      ],
      { id: 'org-1', name: 'Rotoplas' }
    );
    mockApiGet({
      orgRoles: [
        { organizationId: 'org-1', role: 'owner' },
        { organizationId: 'org-2', role: 'member' },
      ],
    });
    renderWithQueryClient(<AccountPanel />);

    expect(await screen.findByText('Rotoplas')).toBeInTheDocument();
    expect(await screen.findByText('Propietario')).toBeInTheDocument();
    expect(screen.getByText('Otra empresa')).toBeInTheDocument();
    expect(screen.getByText('Integrante')).toBeInTheDocument();
    expect(screen.getByText('Activa')).toBeInTheDocument();
  });

  it('lista las propiedades con el rol real del usuario en cada una', async () => {
    vi.mocked(api.get).mockImplementation((path: unknown) => {
      const url = String(path);
      if (url === GOOGLE_ACCOUNT_PATH) return Promise.resolve({ connected: false });
      if (url === '/organizations/my-roles') return Promise.resolve([]);
      if (url === '/properties')
        return Promise.resolve([{ alias: 'sitio-web', accountId: 'a', containerId: 'c', credentialsRef: 'r' } as GtmProperty]);
      if (url === '/properties/sitio-web/my-role') return Promise.resolve({ role: 'editor' });
      return Promise.resolve(undefined);
    });
    renderWithQueryClient(<AccountPanel />);

    expect(await screen.findByText('sitio-web')).toBeInTheDocument();
    expect(await screen.findByText('Editor')).toBeInTheDocument();
  });

  it('sin cuenta de Google vinculada, avisa que no hay ninguna', async () => {
    renderWithQueryClient(<AccountPanel />);

    expect(
      await screen.findByText('No hay ninguna cuenta de Google conectada a tu inicio de sesión.')
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Desconectar' })).not.toBeInTheDocument();
  });

  it('con cuenta vinculada, muestra el email y el botón para desvincular', async () => {
    mockApiGet({ googleAccount: { connected: true, accountId: 'acc-1', email: 'ana@ejemplo.com' } });
    renderWithQueryClient(<AccountPanel />);

    expect(await screen.findByText('ana@ejemplo.com')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Desconectar' })).toBeInTheDocument();
  });

  it('desvincular pide confirmación antes de llamar a la API', async () => {
    mockApiGet({ googleAccount: { connected: true, accountId: 'acc-1', email: 'ana@ejemplo.com' } });
    vi.mocked(api.post).mockResolvedValue({ status: true });
    const user = userEvent.setup();
    renderWithQueryClient(<AccountPanel />);

    await screen.findByText('ana@ejemplo.com');
    await user.click(screen.getByRole('button', { name: 'Desconectar' }));

    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText('¿Desconectar esta cuenta de Google?')).toBeInTheDocument();
    expect(api.post).not.toHaveBeenCalled();

    await user.click(within(dialog).getByRole('button', { name: 'Cancelar' }));
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(api.post).not.toHaveBeenCalled();
  });

  it('confirmar desvincular llama a la API con el accountId y muestra un toast de éxito', async () => {
    mockApiGet({ googleAccount: { connected: true, accountId: 'acc-1', email: 'ana@ejemplo.com' } });
    vi.mocked(api.post).mockResolvedValue({ status: true });
    const user = userEvent.setup();
    renderWithQueryClient(<AccountPanel />);

    await screen.findByText('ana@ejemplo.com');
    await user.click(screen.getByRole('button', { name: 'Desconectar' }));
    const dialog = await screen.findByRole('alertdialog');
    await user.click(within(dialog).getByRole('button', { name: 'Desconectar' }));

    await waitFor(() => expect(api.post).toHaveBeenCalledWith('/auth-extra/google-account/unlink', { accountId: 'acc-1' }));
    expect(toast.success).toHaveBeenCalledWith('Se desconectó la cuenta de Google de tu inicio de sesión.');
  });

  it('si falla desvincular, muestra un toast de error', async () => {
    mockApiGet({ googleAccount: { connected: true, accountId: 'acc-1', email: 'ana@ejemplo.com' } });
    vi.mocked(api.post).mockRejectedValue(new Error('no se pudo'));
    const user = userEvent.setup();
    renderWithQueryClient(<AccountPanel />);

    await screen.findByText('ana@ejemplo.com');
    await user.click(screen.getByRole('button', { name: 'Desconectar' }));
    const dialog = await screen.findByRole('alertdialog');
    await user.click(within(dialog).getByRole('button', { name: 'Desconectar' }));

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('no se pudo'));
  });

  describe('cambiar contraseña', () => {
    async function openPasswordDialog(user: ReturnType<typeof userEvent.setup>) {
      await user.click(screen.getByRole('button', { name: 'Cambiar contraseña' }));
      await screen.findByRole('dialog');
    }

    async function fillPasswordForm(user: ReturnType<typeof userEvent.setup>, current: string, next: string, confirm: string) {
      await user.type(screen.getByLabelText('Contraseña actual'), current);
      await user.type(screen.getByLabelText('Contraseña nueva'), next);
      await user.type(screen.getByLabelText('Confirmar contraseña nueva'), confirm);
    }

    it('los campos viven detrás de "Cambiar contraseña", no a la vista de entrada', async () => {
      renderWithQueryClient(<AccountPanel />);
      await screen.findByText('Usuaria Real');

      expect(screen.getByRole('button', { name: 'Cambiar contraseña' })).toBeInTheDocument();
      expect(screen.queryByLabelText('Contraseña actual')).not.toBeInTheDocument();
    });

    it('el botón queda deshabilitado hasta completar los 3 campos válidos', async () => {
      const user = userEvent.setup();
      renderWithQueryClient(<AccountPanel />);
      await screen.findByText('Usuaria Real');
      await openPasswordDialog(user);

      const submit = screen.getByRole('button', { name: 'Guardar contraseña' });
      expect(submit).toBeDisabled();

      await fillPasswordForm(user, 'actual123', 'nuevaClave123', 'nuevaClave123');
      expect(submit).not.toBeDisabled();
    });

    it('si las contraseñas nuevas no coinciden, avisa y no habilita el botón', async () => {
      const user = userEvent.setup();
      renderWithQueryClient(<AccountPanel />);
      await screen.findByText('Usuaria Real');
      await openPasswordDialog(user);

      await fillPasswordForm(user, 'actual123', 'nuevaClave123', 'otraClave123');

      expect(screen.getByText('Las contraseñas no coinciden.')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Guardar contraseña' })).toBeDisabled();
    });

    it('al confirmar, llama a authClient.changePassword y cierra el diálogo', async () => {
      vi.mocked(authClient.changePassword).mockResolvedValue({ data: {}, error: null } as Awaited<
        ReturnType<typeof authClient.changePassword>
      >);
      const user = userEvent.setup();
      renderWithQueryClient(<AccountPanel />);
      await screen.findByText('Usuaria Real');
      await openPasswordDialog(user);

      await fillPasswordForm(user, 'actual123', 'nuevaClave123', 'nuevaClave123');
      await user.click(screen.getByRole('button', { name: 'Guardar contraseña' }));

      await waitFor(() =>
        expect(authClient.changePassword).toHaveBeenCalledWith({
          currentPassword: 'actual123',
          newPassword: 'nuevaClave123',
        })
      );
      expect(toast.success).toHaveBeenCalledWith('Se actualizó tu contraseña.');
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });

    it('si Better Auth rechaza el cambio (ej. contraseña actual incorrecta), muestra el error real y deja el diálogo abierto', async () => {
      vi.mocked(authClient.changePassword).mockResolvedValue({
        data: null,
        error: { message: 'La contraseña actual es incorrecta' },
      } as Awaited<ReturnType<typeof authClient.changePassword>>);
      const user = userEvent.setup();
      renderWithQueryClient(<AccountPanel />);
      await screen.findByText('Usuaria Real');
      await openPasswordDialog(user);

      await fillPasswordForm(user, 'incorrecta', 'nuevaClave123', 'nuevaClave123');
      await user.click(screen.getByRole('button', { name: 'Guardar contraseña' }));

      await waitFor(() => expect(toast.error).toHaveBeenCalledWith('La contraseña actual es incorrecta'));
      expect(screen.getByRole('dialog')).toBeInTheDocument();
    });

    it('cerrar el diálogo sin enviar descarta lo tipeado', async () => {
      const user = userEvent.setup();
      renderWithQueryClient(<AccountPanel />);
      await screen.findByText('Usuaria Real');
      await openPasswordDialog(user);

      await user.type(screen.getByLabelText('Contraseña actual'), 'algo');
      await user.keyboard('{Escape}');
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

      await openPasswordDialog(user);
      expect(screen.getByLabelText('Contraseña actual')).toHaveValue('');
    });
  });
});
