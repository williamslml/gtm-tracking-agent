/**
 * Banner de "confirma tu correo o se borra la cuenta en N días" — pedido
 * explícito del usuario (ver src/auth/unverified-account-cleanup.ts en el
 * backend). Nunca debe aparecer para sesiones ya verificadas (Google, o
 * email+contraseña ya confirmada).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { VerifyEmailBanner } from './verify-email-banner';
import { authClient } from './../lib/auth-client';
import { toast } from 'sonner';

vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock('../lib/auth-client', () => ({
  authClient: { useSession: vi.fn(), sendVerificationEmail: vi.fn() },
}));

function mockSession(user: { emailVerified: boolean; email: string; createdAt: Date } | null) {
  vi.mocked(authClient.useSession).mockReturnValue({ data: user ? { user } : null, isPending: false } as ReturnType<
    typeof authClient.useSession
  >);
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('VerifyEmailBanner', () => {
  it('no muestra nada sin sesión', () => {
    mockSession(null);
    const { container } = render(<VerifyEmailBanner />);
    expect(container).toBeEmptyDOMElement();
  });

  it('no muestra nada con el correo ya verificado', () => {
    mockSession({ emailVerified: true, email: 'ya-verificado@ejemplo.com', createdAt: new Date() });
    const { container } = render(<VerifyEmailBanner />);
    expect(container).toBeEmptyDOMElement();
  });

  it('sin verificar, muestra el correo y los días restantes de los 7 totales', () => {
    const createdAt = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000); // hace 2 días
    mockSession({ emailVerified: false, email: 'sin-verificar@ejemplo.com', createdAt });
    render(<VerifyEmailBanner />);

    expect(screen.getByText(/sin-verificar@ejemplo\.com/)).toBeInTheDocument();
    expect(screen.getByText(/5 días/)).toBeInTheDocument();
  });

  it('reenviar llama a authClient.sendVerificationEmail con el correo de la sesión', async () => {
    mockSession({ emailVerified: false, email: 'reenviar@ejemplo.com', createdAt: new Date() });
    vi.mocked(authClient.sendVerificationEmail).mockResolvedValue({ data: { status: true }, error: null } as Awaited<
      ReturnType<typeof authClient.sendVerificationEmail>
    >);
    const user = userEvent.setup();
    render(<VerifyEmailBanner />);

    await user.click(screen.getByRole('button', { name: 'Reenviar correo' }));

    await waitFor(() =>
      expect(authClient.sendVerificationEmail).toHaveBeenCalledWith({ email: 'reenviar@ejemplo.com', callbackURL: '/' })
    );
    await waitFor(() => expect(toast.success).toHaveBeenCalled());
  });

  it('si falla el reenvío, avisa con toast.error en vez de fallar en silencio', async () => {
    mockSession({ emailVerified: false, email: 'falla@ejemplo.com', createdAt: new Date() });
    vi.mocked(authClient.sendVerificationEmail).mockResolvedValue({
      data: null,
      error: { message: 'Ya está verificado' },
    } as Awaited<ReturnType<typeof authClient.sendVerificationEmail>>);
    const user = userEvent.setup();
    render(<VerifyEmailBanner />);

    await user.click(screen.getByRole('button', { name: 'Reenviar correo' }));

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Ya está verificado'));
  });
});
