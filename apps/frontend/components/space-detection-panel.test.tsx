import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';

const mocks = vi.hoisted(() => ({
  detect: vi.fn(), connect: vi.fn(), resume: vi.fn(), remove: vi.fn(), apply: vi.fn(), success: vi.fn(), error: vi.fn(),
}));
vi.mock('sonner', () => ({ toast: { success: mocks.success, error: mocks.error, info: vi.fn() } }));
vi.mock('../lib/space-lifecycle', async (original) => ({
  ...(await original<typeof import('../lib/space-lifecycle')>()),
  detectSpaces: mocks.detect, connectExistingSpace: mocks.connect, resumeSpace: mocks.resume, deleteIncompleteSpace: mocks.remove,
}));
vi.mock('../lib/space-update', async (original) => ({
  ...(await original<typeof import('../lib/space-update')>()),
  applySpaceUpdate: mocks.apply,
}));

import { SpaceDetectionPanel, type DetectionGate } from './space-detection-panel';

const ACCOUNT = 'a'.repeat(32);
const space = { key: 'k', workerUrl: 'https://gtm-agent-a-1a2b3c4d.cuenta.workers.dev', name: 'Equipo', role: 'owner' as const, joinedAt: 0 };
const complete = { kind: 'own_complete' as const, resourceName: 'gtm-agent-equipo-1a2b3c4d', name: 'Equipo', workerUrl: space.workerUrl, outdated: false, updateState: 'current' };
const partial = { kind: 'own_partial' as const, resourceName: 'gtm-agent-parcial-2b3c4d5e', name: 'Parcial', step: 'worker_deployed' };
const found = (spaces: unknown[], extra: Record<string, unknown> = {}) => ({ spaces, foreignComplete: 0, directoryAvailable: true, ...extra });

let gate: DetectionGate;
const onSpace = vi.fn(async () => undefined);

const unlockedGate = async () => true;
const lockedGate = async () => false;
const captureGate = (value: DetectionGate) => { gate = value; };

function Harness({ unlocked = true }: { unlocked?: boolean }) {
  const [busy, setBusy] = useState(false);
  return <SpaceDetectionPanel accountId={ACCOUNT} displayName="Ana" busy={busy} setBusy={setBusy} ensureUnlocked={unlocked ? unlockedGate : lockedGate}
    onGate={captureGate} onSpace={onSpace} />;
}

beforeEach(() => { vi.clearAllMocks(); gate = { canCreate: false, allowAnother: false }; });
afterEach(() => vi.restoreAllMocks());

describe('detección de espacios en la cuenta de Cloudflare', () => {
  it('muestra el estado de carga y después permite crear si no hay nada', async () => {
    mocks.detect.mockResolvedValue(found([]));
    render(<Harness />);
    expect(screen.getByRole('status')).toHaveTextContent('Revisando tu cuenta de Cloudflare');
    expect(await screen.findByText(/Todavía no hay espacios en esta cuenta/)).toBeInTheDocument();
    await waitFor(() => expect(gate).toEqual({ canCreate: true, allowAnother: false }));
    expect(mocks.detect).toHaveBeenCalledWith(ACCOUNT);
  });

  it('si ya tiene un espacio completo ofrece «Iniciar sesión» y no deja crear hasta que lo pida', async () => {
    mocks.detect.mockResolvedValue(found([complete]));
    mocks.connect.mockResolvedValue(space);
    render(<Harness />);
    expect(await screen.findByText('Ya tienes un espacio en esta cuenta')).toBeInTheDocument();
    expect(gate.canCreate).toBe(false);
    await userEvent.click(screen.getByRole('button', { name: 'Iniciar sesión' }));
    await waitFor(() => expect(onSpace).toHaveBeenCalledWith(space));
    expect(mocks.connect).toHaveBeenCalledWith(ACCOUNT, complete.resourceName);
  });

  it('crear otro espacio es una decisión explícita y se avisa que ya tiene uno', async () => {
    mocks.detect.mockResolvedValue(found([complete]));
    render(<Harness />);
    await userEvent.click(await screen.findByRole('button', { name: 'Crear otro espacio' }));
    expect(screen.getByText('Ya tienes un espacio en esta cuenta. Se creará uno adicional.')).toBeInTheDocument();
    await waitFor(() => expect(gate).toEqual({ canCreate: true, allowAnother: true }));
  });

  it('si está desactualizado ofrece «Actualizar»: entra y aplica la actualización existente', async () => {
    mocks.detect.mockResolvedValue(found([{ ...complete, outdated: true, updateState: 'update_available' }]));
    mocks.connect.mockResolvedValue(space);
    mocks.apply.mockResolvedValue({ ok: true, updated: true, migrationsApplied: 1, verified: true, workerVersion: 3 });
    render(<Harness />);
    expect(await screen.findByText(/Tiene una actualización pendiente/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Actualizar' }));
    await waitFor(() => expect(mocks.apply).toHaveBeenCalledWith(space));
    expect(mocks.success).toHaveBeenCalledWith('El espacio se actualizó.');
    expect(onSpace).toHaveBeenCalledWith(space);
  });

  it('un espacio de otra persona solo se cuenta, explica la invitación y deja crear el propio', async () => {
    mocks.detect.mockResolvedValue(found([], { foreignComplete: 1 }));
    render(<Harness />);
    expect(await screen.findByText(/espacio de otra persona/)).toBeInTheDocument();
    expect(screen.getByText(/necesitas una invitación/)).toBeInTheDocument();
    await waitFor(() => expect(gate.canCreate).toBe(true));
  });

  it('una creación interrumpida se puede retomar', async () => {
    mocks.detect.mockResolvedValue(found([partial]));
    mocks.resume.mockResolvedValue(space);
    render(<Harness />);
    expect(await screen.findByText('Hay un espacio sin terminar')).toBeInTheDocument();
    expect(screen.getByText(/Servicio publicado/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Retomar' }));
    await waitFor(() => expect(onSpace).toHaveBeenCalledWith(space));
    expect(mocks.resume).toHaveBeenCalledWith(ACCOUNT, partial.resourceName, 'Ana');
  });

  it('eliminar pide confirmación con lo que se borra y avisa que no se puede deshacer', async () => {
    mocks.detect.mockResolvedValueOnce(found([partial])).mockResolvedValue(found([]));
    mocks.remove.mockResolvedValue(undefined);
    render(<Harness />);
    await userEvent.click(await screen.findByRole('button', { name: 'Eliminar y empezar de nuevo' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText(/gtm-agent-parcial-2b3c4d5e/)).toBeInTheDocument();
    expect(within(dialog).getByText(/no se puede deshacer/)).toBeInTheDocument();
    expect(mocks.remove).not.toHaveBeenCalled();

    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancelar' }));
    expect(mocks.remove).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole('button', { name: 'Eliminar y empezar de nuevo' }));
    await userEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Eliminar' }));
    await waitFor(() => expect(mocks.remove).toHaveBeenCalledWith(ACCOUNT, partial.resourceName));
    expect(await screen.findByText(/Todavía no hay espacios en esta cuenta/)).toBeInTheDocument();
    expect(mocks.detect).toHaveBeenCalledTimes(2);
  });

  it('si no se pudo revisar la cuenta, explica y ofrece reintentar sin dejar crear', async () => {
    mocks.detect.mockRejectedValueOnce(new Error('No se pudo revisar tu cuenta de Cloudflare. Inténtalo nuevamente.')).mockResolvedValue(found([]));
    render(<Harness />);
    expect(await screen.findByRole('alert')).toHaveTextContent('No se pudo revisar tu cuenta de Cloudflare');
    expect(gate.canCreate).toBe(false);
    await userEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    await waitFor(() => expect(gate.canCreate).toBe(true));
  });

  it('con la sesión bloqueada pide confirmar la contraseña con un botón', async () => {
    render(<Harness unlocked={false} />);
    expect(await screen.findByRole('button', { name: 'Confirmar contraseña' })).toBeInTheDocument();
    expect(mocks.detect).not.toHaveBeenCalled();
    expect(gate.canCreate).toBe(false);
  });

  it('avisa si el directorio de cuentas no respondió y permite reintentar', async () => {
    mocks.detect.mockResolvedValue(found([], { directoryAvailable: false }));
    render(<Harness />);
    expect(await screen.findByText(/No se pudo consultar el directorio de cuentas/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Reintentar' })).toBeEnabled();
  });

  it('un fallo al entrar se informa con un mensaje y no se pierde la lista', async () => {
    mocks.detect.mockResolvedValue(found([complete]));
    mocks.connect.mockRejectedValue(new Error('No se pudo iniciar sesión en el espacio. Revisa tu contraseña o pide una invitación.'));
    render(<Harness />);
    await userEvent.click(await screen.findByRole('button', { name: 'Iniciar sesión' }));
    await waitFor(() => expect(mocks.error).toHaveBeenCalledWith(expect.stringContaining('pide una invitación')));
    expect(screen.getByText('Ya tienes un espacio en esta cuenta')).toBeInTheDocument();
    expect(onSpace).not.toHaveBeenCalled();
  });
});
