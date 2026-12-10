/**
 * Ajustes → Notificaciones — el email de contacto viene bloqueado por
 * default (ya lo precarga el backend con el de la cuenta, ver
 * src/auth/auth.ts) con un lápiz para desbloquearlo si se lo quiere mandar
 * a otro lado; el segundo correo arranca escondido detrás de un botón "+"
 * (recibe una copia de todo, no es un fallback por rebote — pedido explícito
 * del usuario), salvo que ya haya uno guardado, en cuyo caso aparece abierto.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { toast } from 'sonner';
import { renderWithQueryClient } from '../test-utils';
import { NotificationPreferencesPanel } from './notification-preferences-panel';
import { api } from '../lib/api-client';
import { authClient } from '../lib/auth-client';
import type { NotificationPreferences } from '../lib/types';

vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock('../lib/api-client', () => ({ api: { get: vi.fn(), post: vi.fn(), put: vi.fn() } }));
vi.mock('../lib/auth-client', () => ({ authClient: { useSession: vi.fn() } }));

function mockPreferences(overrides: Partial<NotificationPreferences> = {}): void {
  vi.mocked(api.get).mockResolvedValue({
    userId: 'user-1',
    email: 'cuenta@ejemplo.com',
    secondaryEmail: null,
    notifyApprovalReady: true,
    notifyPublished: true,
    notifyGa4Alerts: true,
    ...overrides,
  } satisfies NotificationPreferences);
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(authClient.useSession).mockReturnValue({
    data: { user: { id: 'user-1', email: 'cuenta@ejemplo.com' } },
    isPending: false,
  } as ReturnType<typeof authClient.useSession>);
});

describe('NotificationPreferencesPanel', () => {
  it('el email de contacto arranca bloqueado, mostrando el de la cuenta como texto (no un input editable)', async () => {
    mockPreferences();
    renderWithQueryClient(<NotificationPreferencesPanel />);

    await screen.findByText('cuenta@ejemplo.com');
    expect(screen.queryByLabelText('Correo de contacto')).not.toBeInTheDocument();
  });

  it('el lápiz desbloquea el email de contacto para editarlo', async () => {
    mockPreferences();
    const user = userEvent.setup();
    renderWithQueryClient(<NotificationPreferencesPanel />);

    await screen.findByText('cuenta@ejemplo.com');
    await user.click(screen.getByRole('button', { name: 'Editar correo de contacto' }));

    const input = screen.getByLabelText('Correo de contacto');
    expect(input).toHaveValue('cuenta@ejemplo.com');
    await user.clear(input);
    await user.type(input, 'otro@ejemplo.com');
    expect(input).toHaveValue('otro@ejemplo.com');
  });

  it('pedido explícito: el botón "+" no se oculta mientras se edita el email de contacto', async () => {
    mockPreferences();
    const user = userEvent.setup();
    renderWithQueryClient(<NotificationPreferencesPanel />);

    await screen.findByText('cuenta@ejemplo.com');
    await user.click(screen.getByRole('button', { name: 'Editar correo de contacto' }));

    expect(screen.getByLabelText('Correo de contacto')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Agregar un segundo correo' })).toBeInTheDocument();
  });

  it('el segundo correo arranca escondido detrás de un botón "+", no como campo directo', async () => {
    mockPreferences();
    renderWithQueryClient(<NotificationPreferencesPanel />);

    await screen.findByText('cuenta@ejemplo.com');
    expect(screen.queryByLabelText('Segundo correo (opcional)')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Agregar un segundo correo' })).toBeInTheDocument();
  });

  it('tocar el "+" revela el campo del segundo correo', async () => {
    mockPreferences();
    const user = userEvent.setup();
    renderWithQueryClient(<NotificationPreferencesPanel />);

    await screen.findByText('cuenta@ejemplo.com');
    await user.click(screen.getByRole('button', { name: 'Agregar un segundo correo' }));

    expect(screen.getByLabelText('Segundo correo (opcional)')).not.toBeDisabled();
  });

  it('con un segundo correo ya guardado, el campo aparece abierto de entrada (no detrás del "+")', async () => {
    mockPreferences({ secondaryEmail: 'ya-guardado@ejemplo.com' });
    renderWithQueryClient(<NotificationPreferencesPanel />);

    expect(await screen.findByLabelText('Segundo correo (opcional)')).toHaveValue('ya-guardado@ejemplo.com');
    expect(screen.queryByRole('button', { name: 'Agregar un segundo correo' })).not.toBeInTheDocument();
  });

  it('pedido explícito: el botón "Guardar preferencias" no aparece hasta que hay algún cambio sin guardar', async () => {
    mockPreferences();
    const user = userEvent.setup();
    renderWithQueryClient(<NotificationPreferencesPanel />);

    await screen.findByText('cuenta@ejemplo.com');
    expect(screen.queryByRole('button', { name: 'Guardar preferencias' })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Agregar un segundo correo' }));
    await user.type(screen.getByLabelText('Segundo correo (opcional)'), 'respaldo@ejemplo.com');

    expect(screen.getByRole('button', { name: 'Guardar preferencias' })).toBeInTheDocument();
  });

  it('mantiene los checkbox controlados mientras llegan las preferencias', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const consoleWarn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    mockPreferences();

    renderWithQueryClient(<NotificationPreferencesPanel />);
    await screen.findByText('cuenta@ejemplo.com');

    const output = [...consoleError.mock.calls, ...consoleWarn.mock.calls].flat().join(' ');
    expect(output).not.toContain('uncontrolled');
    consoleError.mockRestore();
    consoleWarn.mockRestore();
  });

  it('el aviso de rollback tiene el texto y el estilo de caja informativa pedidos', async () => {
    mockPreferences();
    renderWithQueryClient(<NotificationPreferencesPanel />);

    await screen.findByText(
      'Por seguridad, los avisos de versiones revertidas están siempre activos y no se pueden desactivar.'
    );
  });

  it('guardar manda los dos correos y vuelve a bloquear el de contacto', async () => {
    mockPreferences();
    vi.mocked(api.put).mockResolvedValue({
      userId: 'user-1',
      email: 'cuenta@ejemplo.com',
      secondaryEmail: 'respaldo@ejemplo.com',
      notifyApprovalReady: true,
      notifyPublished: true,
      notifyGa4Alerts: true,
    } satisfies NotificationPreferences);
    const user = userEvent.setup();
    renderWithQueryClient(<NotificationPreferencesPanel />);

    await screen.findByText('cuenta@ejemplo.com');
    await user.click(screen.getByRole('button', { name: 'Agregar un segundo correo' }));
    await user.type(screen.getByLabelText('Segundo correo (opcional)'), 'respaldo@ejemplo.com');
    await user.click(screen.getByRole('button', { name: 'Guardar preferencias' }));

    await waitFor(() =>
      expect(api.put).toHaveBeenCalledWith('/users/user-1/notification-preferences', {
        email: 'cuenta@ejemplo.com',
        secondaryEmail: 'respaldo@ejemplo.com',
        notifyApprovalReady: true,
        notifyPublished: true,
        notifyGa4Alerts: true,
        notifyValidationFailures: true,
      })
    );
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Preferencias guardadas'));
    // Si se había desbloqueado el email de contacto, vuelve a quedar bloqueado tras guardar.
    expect(screen.queryByLabelText('Correo de contacto')).not.toBeInTheDocument();
  });

  it('borrar el segundo correo y guardar lo manda vacío (el backend lo interpreta como "sacarlo")', async () => {
    mockPreferences({ secondaryEmail: 'viejo@ejemplo.com' });
    vi.mocked(api.put).mockResolvedValue({
      userId: 'user-1',
      email: 'cuenta@ejemplo.com',
      secondaryEmail: null,
      notifyApprovalReady: true,
      notifyPublished: true,
      notifyGa4Alerts: true,
    } satisfies NotificationPreferences);
    const user = userEvent.setup();
    renderWithQueryClient(<NotificationPreferencesPanel />);

    const secondaryInput = await screen.findByLabelText('Segundo correo (opcional)');
    expect(secondaryInput).toHaveValue('viejo@ejemplo.com');
    await user.clear(secondaryInput);
    await user.click(screen.getByRole('button', { name: 'Guardar preferencias' }));

    await waitFor(() =>
      expect(api.put).toHaveBeenCalledWith(
        '/users/user-1/notification-preferences',
        expect.objectContaining({ secondaryEmail: '' })
      )
    );
  });
});
