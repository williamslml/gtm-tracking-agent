/**
 * Recuperar contraseña — sin ?token= pide el email (mandar el link), con
 * ?token= (el link del email) pide la contraseña nueva.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithQueryClient } from '../test-utils';
import { ResetPasswordPanel } from './reset-password-panel';
import { authClient } from '../lib/auth-client';

vi.mock('../lib/auth-client', () => ({
  authClient: { requestPasswordReset: vi.fn(), resetPassword: vi.fn() },
}));

const routerReplace = vi.fn();
let tokenValue: string | null = null;
vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: routerReplace, push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(tokenValue ? { token: tokenValue } : {}),
}));

beforeEach(() => {
  vi.clearAllMocks();
  tokenValue = null;
});

describe('ResetPasswordPanel', () => {
  it('sin token, pide el email y lo manda con requestPasswordReset', async () => {
    vi.mocked(authClient.requestPasswordReset).mockResolvedValue({ data: {}, error: null } as Awaited<
      ReturnType<typeof authClient.requestPasswordReset>
    >);
    const user = userEvent.setup();
    renderWithQueryClient(<ResetPasswordPanel />);

    await user.type(screen.getByLabelText('Correo'), 'vos@ejemplo.com');
    await user.click(screen.getByRole('button', { name: 'Enviar enlace de recuperación' }));

    await waitFor(() =>
      expect(authClient.requestPasswordReset).toHaveBeenCalledWith({
        email: 'vos@ejemplo.com',
        redirectTo: '/reset-password',
      })
    );
    await screen.findByText(/te enviamos un enlace/);
  });

  it('con token en la URL, pide la contraseña nueva y llama a resetPassword', async () => {
    tokenValue = 'token-abc';
    vi.mocked(authClient.resetPassword).mockResolvedValue({ data: {}, error: null } as Awaited<
      ReturnType<typeof authClient.resetPassword>
    >);
    const user = userEvent.setup();
    renderWithQueryClient(<ResetPasswordPanel />);

    await user.type(screen.getByLabelText('Contraseña nueva'), 'una-contraseña-nueva-123');
    await user.type(screen.getByLabelText('Confirmar contraseña'), 'una-contraseña-nueva-123');
    await user.click(screen.getByRole('button', { name: 'Cambiar contraseña' }));

    await waitFor(() =>
      expect(authClient.resetPassword).toHaveBeenCalledWith({
        newPassword: 'una-contraseña-nueva-123',
        token: 'token-abc',
      })
    );
    await waitFor(() => expect(routerReplace).toHaveBeenCalledWith('/login'));
  });

  it('con token vencido, ofrece pedir uno nuevo en la misma pantalla (no solo el texto del error)', async () => {
    tokenValue = 'token-vencido';
    vi.mocked(authClient.resetPassword).mockResolvedValue({
      data: null,
      error: { message: 'El link expiró' },
    } as Awaited<ReturnType<typeof authClient.resetPassword>>);
    vi.mocked(authClient.requestPasswordReset).mockResolvedValue({ data: {}, error: null } as Awaited<
      ReturnType<typeof authClient.requestPasswordReset>
    >);
    const user = userEvent.setup();
    renderWithQueryClient(<ResetPasswordPanel />);

    await user.type(screen.getByLabelText('Contraseña nueva'), 'una-contraseña-nueva-123');
    await user.type(screen.getByLabelText('Confirmar contraseña'), 'una-contraseña-nueva-123');
    await user.click(screen.getByRole('button', { name: 'Cambiar contraseña' }));

    expect(await screen.findByRole('button', { name: 'Enviar enlace de recuperación' })).toBeInTheDocument();
    expect(screen.getByLabelText('Correo')).toBeInTheDocument();
  });

  it('con token, no deja enviar si las contraseñas no coinciden', async () => {
    tokenValue = 'token-abc';
    const user = userEvent.setup();
    renderWithQueryClient(<ResetPasswordPanel />);

    await user.type(screen.getByLabelText('Contraseña nueva'), 'una-contraseña-nueva-123');
    await user.type(screen.getByLabelText('Confirmar contraseña'), 'otra-cosa-distinta');

    expect(screen.getByRole('button', { name: 'Cambiar contraseña' })).toBeDisabled();
    expect(authClient.resetPassword).not.toHaveBeenCalled();
  });
});
