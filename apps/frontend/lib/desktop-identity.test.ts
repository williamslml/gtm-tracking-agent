import { afterEach, describe, expect, it, vi } from 'vitest';
import { emailProblem, isPasswordLongEnough } from './account-rules';
import { clearTokenCache, getBackendToken, identityErrorMessage, IdentityError, invitationEmail, isResetLink, signIn } from './desktop-identity';

const install = (identity: Record<string, unknown>) => {
  window.desktopBridge = { isDesktop: true, identity } as unknown as Window['desktopBridge'];
};
afterEach(() => { window.desktopBridge = undefined; clearTokenCache(); vi.useRealTimers(); });

const tokenWith = (exp: number) => `h.${btoa(JSON.stringify({ exp })).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_')}.s`;

describe('reglas de la cuenta', () => {
  it('acepta Gmail y correos de empresa, rechaza proveedores personales que no son Gmail', () => {
    expect(emailProblem('Ana@Gmail.com ')).toBeNull();
    expect(emailProblem('ana@googlemail.com')).toBeNull();
    expect(emailProblem('ana@empresa.com.pe')).toBeNull();
    expect(emailProblem('ana@hotmail.com')).toBe('email_domain_not_allowed');
    expect(emailProblem('ana@proton.me')).toBe('email_domain_not_allowed');
    expect(emailProblem('ana')).toBe('invalid_email');
  });

  it('pide al menos 10 caracteres de contraseña', () => {
    expect(isPasswordLongEnough('123456789')).toBe(false);
    expect(isPasswordLongEnough('1234567890')).toBe(true);
  });
});

describe('errores de la cuenta', () => {
  it('muestra textos claros para cada motivo', () => {
    expect(identityErrorMessage('invalid_credentials')).toBe('Correo o contraseña incorrectos.');
    expect(identityErrorMessage('email_domain_not_allowed')).toBe('Usa tu cuenta de Gmail o el correo de tu empresa.');
    expect(identityErrorMessage('try_later', 30)).toBe('Hubo demasiados intentos. Espera 30 segundos e inténtalo nuevamente.');
    expect(identityErrorMessage('network_error')).toMatch(/Revisa tu conexión/);
  });

  it('convierte un rechazo del proceso principal en un error con su motivo', async () => {
    install({ signIn: vi.fn().mockResolvedValue({ ok: false, error: 'try_later', retryAfterSeconds: 60 }) });
    const failure = await signIn('ana@gmail.com', 'x').catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(IdentityError);
    expect((failure as IdentityError).message).toBe('Hubo demasiados intentos. Espera 60 segundos e inténtalo nuevamente.');
  });

  it('quita el prefijo técnico de Electron', async () => {
    install({ signIn: vi.fn().mockRejectedValue(new Error("Error invoking remote method 'identity:sign-in': Error: Falla local.")) });
    await expect(signIn('ana@gmail.com', 'x')).rejects.toThrow(/^Falla local\.$/);
  });
});

describe('enlaces', () => {
  it('reconoce el enlace para restablecer y el correo de la invitación', () => {
    expect(isResetLink('relay-app://reset?space=a&token=b')).toBe(true);
    expect(isResetLink('relay-app://invite?space=a&token=b')).toBe(false);
    expect(invitationEmail('relay-app://invite?space=a&token=b&email=ana%40gmail.com')).toBe('ana@gmail.com');
    expect(invitationEmail('relay-app://invite?space=a&token=b')).toBe('');
  });
});

describe('token para el backend', () => {
  it('reutiliza el token hasta un minuto antes de que venza', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-05T10:00:00Z'));
    const now = Math.floor(Date.now() / 1000);
    const token = vi.fn().mockResolvedValueOnce(tokenWith(now + 600)).mockResolvedValueOnce(tokenWith(now + 1200));
    install({ token });
    const first = await getBackendToken();
    expect(await getBackendToken()).toBe(first);
    expect(token).toHaveBeenCalledTimes(1);
    vi.setSystemTime(new Date(Date.now() + 541_000));
    expect(await getBackendToken()).not.toBe(first);
    expect(token).toHaveBeenCalledTimes(2);
  });

  it('sin sesión no envía token', async () => {
    install({ token: vi.fn().mockRejectedValue(new Error('sin sesión')) });
    await expect(getBackendToken()).resolves.toBeNull();
  });
});
