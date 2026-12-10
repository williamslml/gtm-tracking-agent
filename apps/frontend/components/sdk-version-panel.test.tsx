import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const mocks = vi.hoisted(() => ({ success: vi.fn() }));
vi.mock('sonner', () => ({ toast: { success: mocks.success, error: vi.fn(), info: vi.fn() } }));

import { SdkVersionPanel } from './sdk-version-panel';

const space = { key: 'k', workerUrl: 'https://gtm-agent.team.workers.dev', name: 'Equipo', role: 'owner' as const, joinedAt: 0 };
const release = { version: '1.3.0', notes: ['Corrige un error de scroll.'], minAppVersion: '0.1.0' };
const base = {
  ok: true as const, state: 'update_available', role: 'owner', owner: { email: 'olga@example.com', displayName: 'Olga' },
  installedVersion: '1.2.5', bundledVersion: '1.2.5', release, canUpdate: true, reason: null,
};

function install(status: ReturnType<typeof vi.fn>, apply: ReturnType<typeof vi.fn> = vi.fn()) {
  window.desktopBridge = { sdkUpdate: { status, apply } } as unknown as Window['desktopBridge'];
}
function renderPanel() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}><SdkVersionPanel uid="a@example.com" space={space} /></QueryClientProvider>);
}

beforeEach(() => vi.clearAllMocks());
afterEach(() => { window.desktopBridge = undefined; });

describe('Versión del SDK del espacio', () => {
  it('al día: muestra la versión instalada y no ofrece actualizar', async () => {
    install(vi.fn().mockResolvedValue({ ...base, state: 'up_to_date', canUpdate: false }));
    renderPanel();
    expect(await screen.findByText('Al día')).toBeInTheDocument();
    expect(screen.getByText('Instalada en este espacio: 1.2.5.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Actualizar SDK' })).toBeNull();
    expect(screen.getByText(/script-src/)).toBeInTheDocument();
  });

  it('la persona propietaria ve las notas antes de confirmar y actualiza con la versión que vio', async () => {
    const status = vi.fn().mockResolvedValueOnce(base).mockResolvedValue({ ...base, state: 'up_to_date', installedVersion: '1.3.0', canUpdate: false });
    const apply = vi.fn().mockResolvedValue({ ok: true, updated: true, verified: true, sdkVersion: '1.3.0' });
    install(status, apply);
    renderPanel();
    await userEvent.click(await screen.findByRole('button', { name: 'Actualizar SDK' }));
    expect(await screen.findByText('Corrige un error de scroll.')).toBeInTheDocument();
    expect(apply).not.toHaveBeenCalled();
    const buttons = screen.getAllByRole('button', { name: 'Actualizar SDK' });
    await userEvent.click(buttons[buttons.length - 1]!);
    await waitFor(() => expect(apply).toHaveBeenCalledWith({ key: 'k', version: '1.3.0' }));
    await waitFor(() => expect(mocks.success).toHaveBeenCalled());
  });

  it('un error de la actualización se muestra en el diálogo con «Reintentar»', async () => {
    install(vi.fn().mockResolvedValue(base), vi.fn().mockResolvedValue({ ok: false, error: 'release_signature_invalid' }));
    renderPanel();
    await userEvent.click(await screen.findByRole('button', { name: 'Actualizar SDK' }));
    const buttons = screen.getAllByRole('button', { name: 'Actualizar SDK' });
    await userEvent.click(buttons[buttons.length - 1]!);
    expect(await screen.findByRole('alert')).toHaveTextContent('No se pudo comprobar la firma');
    expect(screen.getByRole('button', { name: 'Reintentar' })).toBeInTheDocument();
  });

  it('quien no organiza ve quién puede actualizar y no tiene el botón', async () => {
    install(vi.fn().mockResolvedValue({ ...base, role: 'member', canUpdate: false, reason: 'owner_must_update' }));
    renderPanel();
    expect(await screen.findByText('Solo la persona propietaria puede actualizar el SDK. Pídeselo a Olga.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Actualizar SDK' })).toBeNull();
  });

  it('sin poder consultar versiones muestra el error con «Reintentar»', async () => {
    install(vi.fn().mockResolvedValue({ ...base, state: 'error', error: 'release_unreachable', release: null, canUpdate: false }));
    renderPanel();
    expect(await screen.findByText(/No se pudo consultar las versiones nuevas del SDK/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Reintentar' })).toBeInTheDocument();
  });
});
