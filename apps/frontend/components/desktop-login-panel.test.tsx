import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const mocks = vi.hoisted(() => ({ replace: vi.fn(), push: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: mocks.replace, push: mocks.push }) }));
vi.mock('./theme-toggle', () => ({ ThemeToggle: () => null }));

import { DesktopLoginPanel } from './desktop-login-panel';
import { getOnboardingStep } from '../lib/desktop-onboarding';

const identity = {
  session: vi.fn(), signIn: vi.fn(), signUp: vi.fn(), resetPassword: vi.fn(), token: vi.fn(),
};
const desktop = { getPendingInvitation: vi.fn(), clearPendingInvitation: vi.fn() };

function renderPanel() {
  render(<QueryClientProvider client={new QueryClient()}><DesktopLoginPanel /></QueryClientProvider>);
  return userEvent.setup();
}

beforeEach(() => {
  vi.resetAllMocks();
  localStorage.clear();
  desktop.getPendingInvitation.mockResolvedValue(null);
  desktop.clearPendingInvitation.mockResolvedValue(undefined);
  window.desktopBridge = { isDesktop: true, ...desktop, identity } as unknown as Window['desktopBridge'];
});
afterEach(() => { window.desktopBridge = undefined; });

describe('iniciar sesión', () => {
  it('muestra el error uniforme de credenciales', async () => {
    identity.signIn.mockResolvedValue({ ok: false, error: 'invalid_credentials' });
    const user = renderPanel();
    await user.type(screen.getByLabelText('Correo'), 'ana@gmail.com');
    await user.type(screen.getByLabelText('Contraseña'), 'incorrecta');
    await user.click(screen.getByRole('button', { name: 'Iniciar sesión' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Correo o contraseña incorrectos.');
    expect(mocks.replace).not.toHaveBeenCalled();
  });

  it('indica cuántos segundos esperar tras varios intentos', async () => {
    identity.signIn.mockResolvedValue({ ok: false, error: 'try_later', retryAfterSeconds: 30 });
    const user = renderPanel();
    await user.type(screen.getByLabelText('Correo'), 'ana@gmail.com');
    await user.type(screen.getByLabelText('Contraseña'), 'incorrecta');
    await user.click(screen.getByRole('button', { name: 'Iniciar sesión' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Espera 30 segundos');
  });

  it('entra y abre la invitación pendiente si la hay', async () => {
    identity.signIn.mockResolvedValue({ ok: true, spaces: 1 });
    desktop.getPendingInvitation.mockResolvedValue('relay-app://invite?space=x&token=y');
    const user = renderPanel();
    await user.type(screen.getByLabelText('Correo'), 'ana@gmail.com');
    await user.type(screen.getByLabelText('Contraseña'), 'correcta123');
    await user.click(screen.getByRole('button', { name: 'Iniciar sesión' }));
    await waitFor(() => expect(mocks.replace).toHaveBeenCalledWith('/accept-invitation'));
    expect(identity.signIn).toHaveBeenCalledWith({ email: 'ana@gmail.com', password: 'correcta123', remember: true });
  });

  it('sin «Mantener la sesión iniciada» pide cerrarla al volver a abrir la app', async () => {
    const user = renderPanel();
    await user.type(screen.getByLabelText('Correo'), 'ana@gmail.com');
    await user.type(screen.getByLabelText('Contraseña'), 'correcta123');
    await user.click(screen.getByLabelText('Mantener la sesión iniciada'));
    await user.click(screen.getByRole('button', { name: 'Iniciar sesión' }));
    await waitFor(() => expect(identity.signIn).toHaveBeenCalledWith({ email: 'ana@gmail.com', password: 'correcta123', remember: false }));
  });
});

describe('crear cuenta', () => {
  async function fill(email: string, password: string, confirmation: string) {
    const user = renderPanel();
    await user.click(screen.getByRole('tab', { name: 'Crear cuenta' }));
    await user.type(screen.getByLabelText('Correo'), email);
    await user.type(screen.getByLabelText('Contraseña'), password);
    await user.type(screen.getByLabelText('Confirma la contraseña'), confirmation);
    await user.click(screen.getByRole('button', { name: 'Crear cuenta' }));
  }

  it('rechaza proveedores personales que no son Gmail sin llamar al proceso principal', async () => {
    await fill('ana@hotmail.com', 'segura12345', 'segura12345');
    expect(await screen.findByRole('alert')).toHaveTextContent('Usa tu cuenta de Gmail o el correo de tu empresa.');
    expect(identity.signUp).not.toHaveBeenCalled();
  });

  it.each(['ana@hotmail.es', 'ana@yahoo.com.mx', 'ana@mail.yahoo.com'])('también rechaza %s', async (email) => {
    await fill(email, 'segura12345', 'segura12345');
    expect(await screen.findByRole('alert')).toHaveTextContent('Usa tu cuenta de Gmail o el correo de tu empresa.');
    expect(identity.signUp).not.toHaveBeenCalled();
  });

  it('si la cuenta ya existe ofrece iniciar sesión con el mismo correo', async () => {
    identity.signUp.mockResolvedValue({ ok: false, error: 'account_exists' });
    await fill('ana@empresa.com', 'segura12345', 'segura12345');
    expect(await screen.findByRole('alert')).toHaveTextContent('Ya tienes una cuenta con este correo.');
    expect(mocks.replace).not.toHaveBeenCalled();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Iniciar sesión' }));
    expect(screen.getByRole('tab', { name: 'Iniciar sesión' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByLabelText('Correo')).toHaveValue('ana@empresa.com');
    expect(screen.getByLabelText('Contraseña')).toHaveValue('');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('pide al menos 10 caracteres', async () => {
    await fill('ana@gmail.com', 'corta', 'corta');
    expect(await screen.findByRole('alert')).toHaveTextContent('al menos 10 caracteres');
    expect(identity.signUp).not.toHaveBeenCalled();
  });

  it('pide que las contraseñas coincidan', async () => {
    await fill('ana@gmail.com', 'segura12345', 'segura12346');
    expect(await screen.findByRole('alert')).toHaveTextContent('Las contraseñas no coinciden');
  });

  it('crea la cuenta y continúa con el perfil', async () => {
    identity.signUp.mockResolvedValue({ ok: true });
    await fill('Ana@Empresa.com', 'segura12345', 'segura12345');
    await waitFor(() => expect(mocks.replace).toHaveBeenCalledWith('/complete-profile'));
    expect(identity.signUp).toHaveBeenCalledWith({ email: 'Ana@Empresa.com', password: 'segura12345' });
    expect(getOnboardingStep('ana@empresa.com')).toBe('profile');
  });
});

describe('restablecer la contraseña', () => {
  it('explica el enlace y lo usa para guardar la contraseña nueva', async () => {
    identity.resetPassword.mockResolvedValue({ ok: true });
    const user = renderPanel();
    await user.click(screen.getByRole('button', { name: '¿Olvidaste tu contraseña?' }));
    expect(screen.getByText(/puede generar un enlace/)).toBeInTheDocument();
    await user.type(screen.getByLabelText('Enlace para restablecer'), 'relay-app://reset?space=x&token=y');
    await user.type(screen.getByLabelText('Contraseña nueva'), 'nueva123456');
    await user.type(screen.getByLabelText('Confirma la contraseña'), 'nueva123456');
    await user.click(screen.getByRole('button', { name: 'Guardar contraseña' }));
    await waitFor(() => expect(identity.resetPassword).toHaveBeenCalledWith({ link: 'relay-app://reset?space=x&token=y', password: 'nueva123456' }));
    expect(desktop.clearPendingInvitation).toHaveBeenCalledWith('relay-app://reset?space=x&token=y');
    expect(mocks.replace).toHaveBeenCalledWith('/');
  });

  it('abre directo el formulario cuando el enlace llegó desde el sistema', async () => {
    desktop.getPendingInvitation.mockResolvedValue('relay-app://reset?space=x&token=y');
    renderPanel();
    expect(await screen.findByDisplayValue('relay-app://reset?space=x&token=y')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Guardar contraseña' })).toBeInTheDocument();
  });

  it('muestra un error claro si el enlace no sirve', async () => {
    identity.resetPassword.mockResolvedValue({ ok: false, error: 'invalid_reset_link' });
    const user = renderPanel();
    await user.click(screen.getByRole('button', { name: '¿Olvidaste tu contraseña?' }));
    await user.type(screen.getByLabelText('Enlace para restablecer'), 'relay-app://reset?x=1');
    await user.type(screen.getByLabelText('Contraseña nueva'), 'nueva123456');
    await user.type(screen.getByLabelText('Confirma la contraseña'), 'nueva123456');
    await user.click(screen.getByRole('button', { name: 'Guardar contraseña' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Pide uno nuevo a la persona propietaria de tu espacio.');
    expect(mocks.replace).not.toHaveBeenCalled();
  });

  it('con el enlace vencido explica cómo seguir y deja de abrirlo en cada inicio', async () => {
    identity.resetPassword.mockResolvedValue({ ok: false, error: 'reset_link_expired_or_used' });
    const user = renderPanel();
    await user.click(screen.getByRole('button', { name: '¿Olvidaste tu contraseña?' }));
    await user.type(screen.getByLabelText('Enlace para restablecer'), 'relay-app://reset?x=1');
    await user.type(screen.getByLabelText('Contraseña nueva'), 'nueva123456');
    await user.type(screen.getByLabelText('Confirma la contraseña'), 'nueva123456');
    await user.click(screen.getByRole('button', { name: 'Guardar contraseña' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('El enlace ya se usó o venció. Pide uno nuevo a la persona propietaria de tu espacio.');
    expect(desktop.clearPendingInvitation).toHaveBeenCalledWith('relay-app://reset?x=1');
  });
});
