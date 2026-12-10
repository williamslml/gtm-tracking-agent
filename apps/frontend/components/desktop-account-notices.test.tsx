import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DesktopAccountNotices } from './desktop-account-notices';

const identity = { notices: vi.fn(), dismissNotices: vi.fn(), updateOldPassword: vi.fn() };
const EMPTY = { notices: [], passwordStatus: { updated: [], stale: [] } };

beforeEach(() => {
  vi.resetAllMocks();
  identity.dismissNotices.mockResolvedValue({ ok: true });
  window.desktopBridge = { isDesktop: true, identity } as unknown as Window['desktopBridge'];
});
afterEach(() => { window.desktopBridge = undefined; });

describe('avisos de la cuenta', () => {
  it('sin novedades no muestra nada', async () => {
    identity.notices.mockResolvedValue(EMPTY);
    render(<DesktopAccountNotices />);
    await waitFor(() => expect(identity.notices).toHaveBeenCalled());
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('dice en qué espacio, quién y cuándo cambió la contraseña, y se cierra con «Entendido»', async () => {
    identity.notices.mockResolvedValue({
      notices: [
        { id: 'n1', kind: 'password_reset', createdAt: 1764931200, by: { email: 'jefa@empresa.com', displayName: 'Jefa' }, spaceName: 'Equipo' },
        { id: 'n2', kind: 'reinvited', createdAt: 1764931200, by: { email: 'jefa@empresa.com', displayName: null }, spaceName: 'Ventas' },
      ],
      passwordStatus: { updated: [{ name: 'Marketing' }], stale: [] },
    });
    const user = userEvent.setup();
    render(<DesktopAccountNotices />);
    expect(await screen.findByRole('dialog')).toHaveTextContent('Cambios en tu cuenta');
    expect(screen.getByText(/En «Equipo», Jefa \(jefa@empresa\.com\) generó un enlace/)).toBeInTheDocument();
    expect(screen.getByText(/En «Ventas», jefa@empresa\.com te volvió a invitar/)).toHaveTextContent('Se cerró la sesión en tus otros equipos.');
    expect(screen.getByText('Actualizamos tu contraseña en «Marketing».')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Entendido' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(identity.dismissNotices).toHaveBeenCalled();
  });

  it('resuelve con la contraseña anterior los espacios que siguen con ella', async () => {
    identity.notices
      .mockResolvedValueOnce({ notices: [], passwordStatus: { updated: [], stale: [{ name: 'Ventas' }] } })
      .mockResolvedValueOnce({ notices: [], passwordStatus: { updated: [{ name: 'Ventas' }], stale: [] } });
    identity.updateOldPassword.mockResolvedValueOnce({ ok: false, error: 'invalid_credentials' }).mockResolvedValueOnce({ ok: true, updated: 1, stale: 0 });
    const user = userEvent.setup();
    render(<DesktopAccountNotices />);
    expect(await screen.findByText(/Este espacio sigue con tu contraseña anterior: «Ventas»/)).toBeInTheDocument();
    await user.type(screen.getByLabelText('Contraseña anterior'), 'equivocada1');
    await user.click(screen.getByRole('button', { name: 'Actualizar espacios' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Correo o contraseña incorrectos.');
    await user.clear(screen.getByLabelText('Contraseña anterior'));
    await user.type(screen.getByLabelText('Contraseña anterior'), 'anterior123');
    await user.click(screen.getByRole('button', { name: 'Actualizar espacios' }));
    expect(await screen.findByText('Actualizamos tu contraseña en «Ventas».')).toBeInTheDocument();
    expect(identity.updateOldPassword).toHaveBeenLastCalledWith({ password: 'anterior123' });
    expect(screen.queryByLabelText('Contraseña anterior')).not.toBeInTheDocument();
  });
});
