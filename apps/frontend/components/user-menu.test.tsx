/**
 * Bloque de usuario al pie del sidebar (pedido explícito, ver
 * Sidebar-plantilla.htm) — reemplaza a la vieja tab "Cuenta" de Ajustes.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithQueryClient } from '../test-utils';
import { UserMenu } from './user-menu';
import { authClient } from '../lib/auth-client';

vi.mock('../lib/auth-client', () => ({
  authClient: { useSession: vi.fn(), signOut: vi.fn() },
}));

const mockReplace = vi.fn();
vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: mockReplace, push: vi.fn() }),
}));

function mockSession(user: { email: string; name?: string; username?: string } | null) {
  vi.mocked(authClient.useSession).mockReturnValue({ data: user ? { user } : null, isPending: false } as ReturnType<
    typeof authClient.useSession
  >);
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('UserMenu', () => {
  it('sin sesión, no renderiza nada', () => {
    mockSession(null);
    renderWithQueryClient(<UserMenu />);
    expect(screen.queryByTestId('user-menu-trigger')).not.toBeInTheDocument();
  });

  it('muestra el nombre (o username si no hay nombre) y el email', () => {
    mockSession({ email: 'ana@ejemplo.com', name: 'Ana Pérez', username: 'anap' });
    renderWithQueryClient(<UserMenu />);
    expect(screen.getByTestId('current-user-name')).toHaveTextContent('Ana Pérez');
    expect(screen.getByTestId('current-user-email')).toHaveTextContent('ana@ejemplo.com');
  });

  it('sin nombre, cae al username; sin ninguno de los dos, cae al email', () => {
    mockSession({ email: 'ana@ejemplo.com', username: 'anap' });
    renderWithQueryClient(<UserMenu />);
    expect(screen.getByTestId('current-user-name')).toHaveTextContent('anap');
  });

  it('clickear el botón abre el popover con el toggle de tema, "Ajustes" (que vive acá, ya no en el sidebar) y "Cerrar sesión"', async () => {
    mockSession({ email: 'ana@ejemplo.com', name: 'Ana Pérez' });
    const user = userEvent.setup();
    renderWithQueryClient(<UserMenu />);

    expect(screen.queryByText('Cerrar sesión')).not.toBeInTheDocument();
    await user.click(screen.getByTestId('user-menu-trigger'));

    await waitFor(() => expect(screen.getByText('Cerrar sesión')).toBeInTheDocument());
    expect(screen.getByTestId('theme-toggle')).toBeInTheDocument();
    const settingsLink = screen.getByRole('link', { name: 'Ajustes' });
    expect(settingsLink).toHaveAttribute('href', '/settings');
  });

  it('el popover incluye "Mi cuenta", que lleva a /account (la cuenta de Google del login, separada de Ajustes)', async () => {
    mockSession({ email: 'ana@ejemplo.com', name: 'Ana Pérez' });
    const user = userEvent.setup();
    renderWithQueryClient(<UserMenu />);

    await user.click(screen.getByTestId('user-menu-trigger'));

    const accountLink = await screen.findByRole('link', { name: 'Mi cuenta' });
    expect(accountLink).toHaveAttribute('href', '/account');
  });

  it('cierra el popover al navegar a Mi cuenta o Ajustes', async () => {
    mockSession({ email: 'ana@ejemplo.com', name: 'Ana Pérez' });
    const user = userEvent.setup();
    renderWithQueryClient(<UserMenu />);

    await user.click(screen.getByTestId('user-menu-trigger'));
    await user.click(await screen.findByRole('link', { name: 'Mi cuenta' }));

    await waitFor(() => expect(screen.queryByText('Cerrar sesión')).not.toBeInTheDocument());
  });

  it('"Cerrar sesión" llama a authClient.signOut y redirige a /login', async () => {
    mockSession({ email: 'ana@ejemplo.com', name: 'Ana Pérez' });
    vi.mocked(authClient.signOut).mockResolvedValue(undefined as Awaited<ReturnType<typeof authClient.signOut>>);
    const user = userEvent.setup();
    renderWithQueryClient(<UserMenu />);

    await user.click(screen.getByTestId('user-menu-trigger'));
    await user.click(await screen.findByText('Cerrar sesión'));

    await waitFor(() => expect(authClient.signOut).toHaveBeenCalled());
    expect(mockReplace).toHaveBeenCalledWith('/login');
  });
});
