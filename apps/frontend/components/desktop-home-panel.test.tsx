import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const mocks = vi.hoisted(() => ({
  getSpace: vi.fn(), listMembers: vi.fn(), listInvitations: vi.fn(), setPublish: vi.fn(), leave: vi.fn(),
  createReset: vi.fn(), success: vi.fn(), error: vi.fn(), info: vi.fn(),
}));
vi.mock('sonner', () => ({ toast: { success: mocks.success, error: mocks.error, info: mocks.info } }));
vi.mock('../lib/space-client', () => ({
  getSpace: mocks.getSpace, listMembers: mocks.listMembers, listInvitations: mocks.listInvitations,
  setPublishPermission: mocks.setPublish, leaveSpace: mocks.leave, forgetSpace: vi.fn(), inviteMember: vi.fn(),
  joinSpace: vi.fn(), removeDevice: vi.fn(), createPasswordReset: mocks.createReset, removeMember: vi.fn(), revokeInvitation: vi.fn(),
}));
vi.mock('./desktop-workspace-picker', () => ({ DesktopWorkspacePicker: () => null }));
const space = { key: 'k', workerUrl: 'https://gtm-agent.team.workers.dev', name: 'Equipo', role: 'owner' as const, joinedAt: 0 };
vi.mock('../hooks/use-desktop-identity', () => ({
  useDesktopIdentity: () => ({ account: { id: 'a@example.com', email: 'a@example.com', displayName: 'Ana' }, isLoading: false }),
  DESKTOP_IDENTITY_KEY: ['desktop-identity'],
}));
vi.mock('./desktop-unlock-dialog', () => ({ useUnlockGate: () => ({ ensureUnlocked: async () => true, unlockDialog: null }) }));
vi.mock('../hooks/use-desktop-spaces', () => ({
  useDesktopSpaces: () => ({ selected: space, select: vi.fn(), clear: vi.fn(), reload: vi.fn() }),
}));

import { DesktopSpacesPanel } from './desktop-home-panel';

const members = [
  { id: 'owner', email: 'o@example.com', displayName: 'Olga', role: 'owner', canPublish: true, joinedAt: 1, devices: [] },
  { id: 'guest', email: 'g@example.com', displayName: 'Gael', role: 'member', canPublish: false, joinedAt: 2, devices: [] },
];

function renderAs(id: 'owner' | 'guest') {
  const member = members.find((item) => item.id === id)!;
  mocks.getSpace.mockResolvedValue({ name: 'Equipo', createdAt: 0, deviceId: 'd', member });
  render(<QueryClientProvider client={new QueryClient()}><DesktopSpacesPanel /></QueryClientProvider>);
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.listMembers.mockResolvedValue(members);
  mocks.listInvitations.mockResolvedValue([]);
});

describe('integrantes del espacio', () => {
  it('permite a quien organiza conceder la capacidad de publicar', async () => {
    mocks.setPublish.mockResolvedValue({ memberId: 'guest', canPublish: true });
    renderAs('owner');
    await userEvent.setup().click(await screen.findByRole('switch', { name: 'Puede publicar: Gael' }));
    await waitFor(() => expect(mocks.setPublish).toHaveBeenCalledWith(space, 'guest', true));
    expect(mocks.success).toHaveBeenCalledWith('Esta persona ya puede publicar.');
    expect(screen.queryByRole('switch', { name: 'Puede publicar: Olga' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Invitar' })).toBeInTheDocument();
  });

  it('quien organiza genera y copia el enlace para restablecer la contraseña de otra persona', async () => {
    mocks.createReset.mockResolvedValue({ link: 'relay-app://reset?space=s&token=t' });
    const user = userEvent.setup();
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    renderAs('owner');
    const buttons = await screen.findAllByRole('button', { name: 'Restablecer contraseña' });
    // Solo la fila de Gael: la propia no tiene la acción.
    expect(buttons).toHaveLength(1);
    await user.click(buttons[0]!);
    await waitFor(() => expect(mocks.createReset).toHaveBeenCalledWith(space, 'guest'));
    expect(writeText).toHaveBeenCalledWith('relay-app://reset?space=s&token=t');
    expect(mocks.success).toHaveBeenCalledWith(expect.stringContaining('Copiaste el enlace para Gael'));
    expect(screen.getByText('relay-app://reset?space=s&token=t')).toBeInTheDocument();
  });

  it('no muestra administración a un integrante y le pide confirmar antes de salir', async () => {
    mocks.leave.mockResolvedValue(undefined);
    renderAs('guest');
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Salir del espacio' }));
    expect(screen.queryByRole('switch')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Invitar' })).toBeNull();
    expect(mocks.listInvitations).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Restablecer contraseña' })).toBeNull();
    expect(mocks.leave).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Salir del espacio' }));
    await waitFor(() => expect(mocks.leave).toHaveBeenCalledWith(space));
  });
});
