import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const mocks = vi.hoisted(() => ({
  replace: vi.fn(), identity: vi.fn(), spaces: vi.fn(), setProfile: vi.fn(), get: vi.fn(), post: vi.fn(),
  joinSpace: vi.fn(), ensureUnlocked: vi.fn(), select: vi.fn(), reload: vi.fn(),
}));
const router = { replace: (path: string) => mocks.replace(path), push: () => undefined };
vi.mock('next/navigation', () => ({ useRouter: () => router }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock('../hooks/use-desktop-identity', () => ({ useDesktopIdentity: () => mocks.identity(), DESKTOP_IDENTITY_KEY: ['desktop-identity'] }));
vi.mock('../hooks/use-desktop-spaces', () => ({ useDesktopSpaces: () => mocks.spaces() }));
vi.mock('../lib/desktop-identity', () => ({ setProfile: mocks.setProfile }));
vi.mock('../lib/api-client', () => ({ api: { get: mocks.get, post: mocks.post } }));
vi.mock('../lib/space-client', () => ({ joinSpace: mocks.joinSpace }));
vi.mock('./desktop-unlock-dialog', () => ({ useUnlockGate: () => ({ ensureUnlocked: mocks.ensureUnlocked, unlockDialog: null }) }));
vi.mock('./desktop-workspace-picker', () => ({ DesktopWorkspacePicker: () => <div>Selector de Cloudflare</div> }));

import { DesktopCompleteProfilePanel } from './desktop-complete-profile-panel';
import { getOnboardingStep, setOnboardingStep } from '../lib/desktop-onboarding';

const ID = 'ana@gmail.com';
const account = (displayName: string | null) => ({ account: { id: ID, email: ID, displayName }, isLoading: false });
const googleStatus = (gtm: 'connected' | 'disconnected') => ({ email: ID, connections: { gtm, ga4: 'disconnected' }, snapshot: null });

function renderPanel() {
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><DesktopCompleteProfilePanel /></QueryClientProvider>);
  return userEvent.setup();
}

beforeEach(() => {
  vi.resetAllMocks();
  localStorage.clear();
  mocks.spaces.mockReturnValue({ spaces: [], select: mocks.select, reload: mocks.reload, isLoading: false, isError: false });
  mocks.ensureUnlocked.mockResolvedValue(true);
});

describe('completar la cuenta', () => {
  it('sin sesión vuelve al acceso', async () => {
    mocks.identity.mockReturnValue({ account: null, isLoading: false });
    renderPanel();
    await waitFor(() => expect(mocks.replace).toHaveBeenCalledWith('/login'));
  });

  it('pide el nombre, luego Google y por último el espacio', async () => {
    mocks.identity.mockReturnValue(account(null));
    mocks.setProfile.mockResolvedValue(undefined);
    mocks.get.mockResolvedValue(googleStatus('connected'));
    setOnboardingStep(ID, 'profile');
    const user = renderPanel();
    await user.type(await screen.findByLabelText('Nombre de usuario'), 'Ana');
    await user.click(screen.getByRole('button', { name: 'Continuar' }));
    await waitFor(() => expect(mocks.setProfile).toHaveBeenCalledWith('Ana'));
    expect(await screen.findByText('Conecta tu cuenta de Google')).toBeInTheDocument();
    expect(getOnboardingStep(ID)).toBe('google');
    expect(screen.getByText(/mismo correo de tu cuenta/)).toBeInTheDocument();
    await user.click(await screen.findByRole('button', { name: 'Continuar' }));
    expect(await screen.findByText('Elige tu espacio')).toBeInTheDocument();
    expect(getOnboardingStep(ID)).toBe('space');
  });

  it('no deja continuar sin conectar Google, pero permite hacerlo después', async () => {
    mocks.identity.mockReturnValue(account('Ana'));
    mocks.get.mockResolvedValue(googleStatus('disconnected'));
    setOnboardingStep(ID, 'google');
    const user = renderPanel();
    expect(await screen.findByRole('button', { name: 'Continuar' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Conectar GTM' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Conectar más tarde' }));
    expect(await screen.findByText('Elige tu espacio')).toBeInTheDocument();
  });

  it('quien llegó invitado ya está dentro y termina', async () => {
    mocks.identity.mockReturnValue(account('Ana'));
    mocks.spaces.mockReturnValue({ spaces: [{ key: 'k', name: 'Equipo', role: 'member', workerUrl: 'https://a.workers.dev', joinedAt: 0 }], select: mocks.select, reload: mocks.reload, isLoading: false, isError: false });
    setOnboardingStep(ID, 'space');
    const user = renderPanel();
    expect(await screen.findByText(/Ya formas parte de Equipo/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Ir al inicio' }));
    expect(mocks.replace).toHaveBeenCalledWith('/');
    expect(getOnboardingStep(ID)).toBeNull();
  });

  it('sin espacio permite crear uno con Cloudflare tras confirmar la contraseña', async () => {
    mocks.identity.mockReturnValue(account('Ana'));
    setOnboardingStep(ID, 'space');
    const user = renderPanel();
    await user.type(await screen.findByLabelText('Nombre del espacio'), 'Mi equipo');
    await user.click(screen.getByRole('button', { name: 'Crear espacio' }));
    expect(await screen.findByText('Selector de Cloudflare')).toBeInTheDocument();
    expect(mocks.ensureUnlocked).toHaveBeenCalled();
  });

  it('sin espacio permite unirse pegando un enlace de invitación', async () => {
    mocks.identity.mockReturnValue(account('Ana'));
    mocks.joinSpace.mockResolvedValue({ ok: true, space: { key: 'k', name: 'Equipo' }, email: ID });
    setOnboardingStep(ID, 'space');
    const user = renderPanel();
    await user.type(await screen.findByLabelText('Enlace de invitación'), 'relay-app://invite?space=a&token=b');
    await user.click(screen.getByRole('button', { name: 'Unirme' }));
    await waitFor(() => expect(mocks.joinSpace).toHaveBeenCalledWith('relay-app://invite?space=a&token=b', 'Ana'));
    expect(mocks.replace).toHaveBeenCalledWith('/');
  });

  it('si la persona cierra la confirmación de contraseña no se une', async () => {
    mocks.identity.mockReturnValue(account('Ana'));
    mocks.ensureUnlocked.mockResolvedValue(false);
    setOnboardingStep(ID, 'space');
    const user = renderPanel();
    await user.type(await screen.findByLabelText('Enlace de invitación'), 'relay-app://invite?space=a&token=b');
    await user.click(screen.getByRole('button', { name: 'Unirme' }));
    await waitFor(() => expect(mocks.ensureUnlocked).toHaveBeenCalled());
    expect(mocks.joinSpace).not.toHaveBeenCalled();
  });
});
