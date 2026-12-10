import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const mocks = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), connect: vi.fn() }));
vi.mock('sonner', () => ({ toast: { success: mocks.success, error: mocks.error, info: vi.fn() } }));
const space = { key: 'k', workerUrl: 'https://gtm-agent.team.workers.dev', name: 'Equipo', role: 'owner' as const, joinedAt: 0 };
vi.mock('../hooks/use-desktop-identity', () => ({
  useDesktopIdentity: () => ({ account: { id: 'a@example.com', email: 'a@example.com', displayName: 'Ana' }, isLoading: false }),
}));
vi.mock('../hooks/use-desktop-spaces', () => ({ useDesktopSpaces: () => ({ selected: space }) }));
vi.mock('../lib/space-client', () => ({ connectCloudflare: mocks.connect }));

import { SpaceUpdateNotice } from './space-update-notice';
import { ownerUpdateMessage } from '../lib/space-update';

const base = {
  ok: true as const, state: 'update_available', blocking: false, workerVersion: 1, bundledVersion: 2, role: 'owner',
  owner: { email: 'olga@example.com', displayName: 'Olga' }, canUpdate: true, reason: null, auto: false, lastFailure: null,
};

function install(api: { check: ReturnType<typeof vi.fn>; apply?: ReturnType<typeof vi.fn>; setAuto?: ReturnType<typeof vi.fn> }) {
  window.desktopBridge = { spaceUpdate: { apply: vi.fn(), setAuto: vi.fn(), ...api } } as unknown as Window['desktopBridge'];
}

function renderNotice() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}><SpaceUpdateNotice /></QueryClientProvider>);
}

beforeEach(() => { vi.clearAllMocks(); });
afterEach(() => { window.desktopBridge = undefined; });

describe('aviso de actualización del espacio', () => {
  it('no muestra nada si el espacio está al día', async () => {
    const check = vi.fn().mockResolvedValue({ ...base, state: 'current', canUpdate: false });
    install({ check });
    const { container } = renderNotice();
    await waitFor(() => expect(check).toHaveBeenCalledWith({ key: 'k' }));
    expect(container).toBeEmptyDOMElement();
  });

  it('quien organiza actualiza con un clic', async () => {
    const check = vi.fn().mockResolvedValueOnce(base).mockResolvedValue({ ...base, state: 'current', canUpdate: false });
    const apply = vi.fn().mockResolvedValue({ ok: true, updated: true, migrationsApplied: 1, verified: true, workerVersion: 2 });
    install({ check, apply });
    renderNotice();
    await userEvent.click(await screen.findByRole('button', { name: 'Actualizar' }));
    expect(apply).toHaveBeenCalledWith({ key: 'k' });
    await waitFor(() => expect(mocks.success).toHaveBeenCalledWith('El espacio se actualizó.'));
    await waitFor(() => expect(screen.queryByRole('status')).not.toBeInTheDocument());
  });

  it('si falla, explica qué pasó y permite reintentar', async () => {
    const apply = vi.fn().mockResolvedValue({ ok: false, error: 'migration_failed', detail: 'Migration 0004_x.sql failed' });
    install({ check: vi.fn().mockResolvedValue(base), apply });
    renderNotice();
    await userEvent.click(await screen.findByRole('button', { name: 'Actualizar' }));
    expect(await screen.findByText(/No se pudo actualizar la base del espacio/)).toBeInTheDocument();
    expect(screen.getByText('Migration 0004_x.sql failed')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    expect(apply).toHaveBeenCalledTimes(2);
  });

  it('ofrece conectar Cloudflare cuando falta la sesión', async () => {
    install({ check: vi.fn().mockResolvedValue(base), apply: vi.fn().mockResolvedValue({ ok: false, error: 'cloudflare_not_connected' }) });
    mocks.connect.mockResolvedValue({ connected: true });
    renderNotice();
    await userEvent.click(await screen.findByRole('button', { name: 'Actualizar' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Conectar Cloudflare' }));
    expect(mocks.connect).toHaveBeenCalledWith(false);
  });

  it('en modo automático actualiza al abrir, pero no después de un fallo', async () => {
    const apply = vi.fn().mockResolvedValue({ ok: true, updated: true, migrationsApplied: 0, verified: true, workerVersion: 2 });
    install({ check: vi.fn().mockResolvedValue({ ...base, auto: true }), apply });
    renderNotice();
    await waitFor(() => expect(apply).toHaveBeenCalledTimes(1));

    window.desktopBridge = undefined;
    const second = vi.fn();
    install({ check: vi.fn().mockResolvedValue({ ...base, auto: true, lastFailure: { error: 'deploy_failed', at: 1, targetVersion: 2 } }), apply: second });
    renderNotice();
    await screen.findAllByRole('button', { name: 'Actualizar' });
    expect(second).not.toHaveBeenCalled();
  });

  it('guarda el modo automático', async () => {
    const setAuto = vi.fn().mockResolvedValue({ auto: true });
    install({ check: vi.fn().mockResolvedValue(base), setAuto });
    renderNotice();
    await userEvent.click(await screen.findByRole('switch'));
    expect(setAuto).toHaveBeenCalledWith({ key: 'k', auto: true });
  });

  it('al resto le dice quién debe actualizar y copia un mensaje', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    install({ check: vi.fn().mockResolvedValue({ ...base, role: 'member', canUpdate: false, reason: 'owner_must_update', state: 'update_required', blocking: true }) });
    renderNotice();
    expect(await screen.findByRole('alert')).toHaveTextContent('necesita una actualización para seguir funcionando');
    expect(screen.getByText(/Solo Olga \(olga@example.com\) puede aplicarla/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Actualizar' })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Copiar mensaje' }));
    expect(writeText).toHaveBeenCalledWith(ownerUpdateMessage('Equipo', 'Olga', true));
  });

  it('si el espacio es más nuevo, pide instalar la última versión de la app', async () => {
    install({ check: vi.fn().mockResolvedValue({ ...base, state: 'app_update_required', blocking: true, canUpdate: false }) });
    renderNotice();
    expect(await screen.findByRole('alert')).toHaveTextContent('Instala la última versión');
  });

  it('si el servicio nuevo no responde, ofrece volver a la versión anterior y copiar el comando de restauración', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    const rollback = vi.fn().mockResolvedValue({ ok: true, rolledBack: true, verified: true, workerVersion: 1 });
    const check = vi.fn().mockResolvedValueOnce(base).mockResolvedValue({ ...base, state: 'update_available', rollbackAvailable: false });
    const apply = vi.fn().mockResolvedValue({
      ok: true, updated: true, migrationsApplied: 1, verified: false, workerVersion: 2, rollbackAvailable: true,
      backup: { bookmark: '00000085-0000024c', restoreCommand: 'npx wrangler d1 time-travel restore gtm-agent-x --bookmark=00000085-0000024c' },
    });
    install({ check, apply });
    (window.desktopBridge as unknown as { spaceUpdate: { rollback: unknown } }).spaceUpdate.rollback = rollback;
    renderNotice();
    await userEvent.click(await screen.findByRole('button', { name: 'Actualizar' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('no respondió como se esperaba');
    expect(screen.getByText(/punto de restauración de la base/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Copiar comando' }));
    expect(writeText).toHaveBeenCalledWith('npx wrangler d1 time-travel restore gtm-agent-x --bookmark=00000085-0000024c');
    await userEvent.click(screen.getByRole('button', { name: 'Volver a la versión anterior' }));
    expect(rollback).toHaveBeenCalledWith({ key: 'k' });
    await waitFor(() => expect(mocks.success).toHaveBeenCalledWith('El espacio volvió a la versión anterior.'));
  });

  it('si no se pudo volver atrás, lo explica y deja reintentar', async () => {
    install({ check: vi.fn().mockResolvedValue({ ...base, state: 'current', canUpdate: false, rollbackAvailable: true }) });
    const rollback = vi.fn().mockResolvedValue({ ok: false, error: 'rollback_failed' });
    (window.desktopBridge as unknown as { spaceUpdate: { rollback: unknown } }).spaceUpdate.rollback = rollback;
    renderNotice();
    await userEvent.click(await screen.findByRole('button', { name: 'Volver a la versión anterior' }));
    expect(await screen.findByText('No se pudo volver a la versión anterior. Inténtalo nuevamente.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Volver a la versión anterior' })).toBeEnabled();
  });

  it('el mensaje para quien organiza no junta ideas con guiones', () => {
    expect(ownerUpdateMessage('Equipo', null, false)).not.toMatch(/ [-–—] /);
  });
});
