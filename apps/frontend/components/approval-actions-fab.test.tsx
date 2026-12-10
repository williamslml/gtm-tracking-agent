/**
 * FAB "Acciones" de Aprobación — aprobar y publicar se delega al panel
 * (onApprove); rechazar / pedir ajustes (REQUIREMENTS.md "④") no publica nada
 * ni toca approval_records, solo deja constancia del motivo (src/approval/
 * rejections.ts) y manda al usuario a Pendientes para seguir ajustando.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithQueryClient } from '../test-utils';
import { ApprovalActionsFab } from './approval-actions-fab';
import { api } from '../lib/api-client';

vi.mock('../lib/api-client', () => ({ api: { get: vi.fn(), post: vi.fn(), put: vi.fn() } }));

const routerPush = vi.fn();
vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: vi.fn(), push: routerPush }),
}));

beforeEach(() => {
  vi.clearAllMocks();
});

describe('ApprovalActionsFab', () => {
  it('deshabilitado, no se puede abrir el menú de acciones', () => {
    renderWithQueryClient(
      <ApprovalActionsFab propertyAlias="sitio-web" workspaceId="ws1" disabled onApprove={vi.fn()} />
    );
    expect(screen.getByRole('button', { name: 'Acciones' })).toBeDisabled();
  });

  it('aprueba y publica: el FAB delega en onApprove y cierra el menú', async () => {
    const onApprove = vi.fn();
    const user = userEvent.setup();
    renderWithQueryClient(
      <ApprovalActionsFab propertyAlias="sitio-web" workspaceId="ws1" onApprove={onApprove} />
    );

    await user.click(screen.getByRole('button', { name: 'Acciones' }));
    await user.click(screen.getByRole('button', { name: 'Publicar' }));

    await waitFor(() => expect(onApprove).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('volver desde el paso de rechazo regresa al menú de acciones', async () => {
    const user = userEvent.setup();
    renderWithQueryClient(
      <ApprovalActionsFab propertyAlias="sitio-web" workspaceId="ws1" onApprove={vi.fn()} />
    );

    await user.click(screen.getByRole('button', { name: 'Acciones' }));
    await user.click(screen.getByRole('button', { name: 'Rechazar' }));
    await screen.findByRole('dialog');
    await user.click(screen.getByRole('button', { name: 'Volver' }));

    expect(await screen.findByRole('button', { name: 'Publicar' })).toBeInTheDocument();
  });

  it('confirma el rechazo con la nota escrita y redirige a Pendientes', async () => {
    vi.mocked(api.post).mockResolvedValue({ id: 'rejection-1' });
    const user = userEvent.setup();
    renderWithQueryClient(
      <ApprovalActionsFab propertyAlias="sitio-web" workspaceId="ws1" onApprove={vi.fn()} />
    );

    await user.click(screen.getByRole('button', { name: 'Acciones' }));
    await user.click(screen.getByRole('button', { name: 'Rechazar' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(screen.getByPlaceholderText(/falta el parámetro de moneda/), 'falta el parámetro de moneda');
    await user.click(screen.getByRole('button', { name: 'Confirmar' }));

    await waitFor(() =>
      expect(api.post).toHaveBeenCalledWith('/properties/sitio-web/reject', {
        workspaceId: 'ws1',
        note: 'falta el parámetro de moneda',
      })
    );
    await waitFor(() => expect(routerPush).toHaveBeenCalledWith('/pending'));
    await waitFor(() => expect(dialog).not.toBeInTheDocument());
  });

  it('la nota es opcional', async () => {
    vi.mocked(api.post).mockResolvedValue({ id: 'rejection-2' });
    const user = userEvent.setup();
    renderWithQueryClient(
      <ApprovalActionsFab propertyAlias="sitio-web" workspaceId="ws1" onApprove={vi.fn()} />
    );

    await user.click(screen.getByRole('button', { name: 'Acciones' }));
    await user.click(screen.getByRole('button', { name: 'Rechazar' }));
    await screen.findByRole('dialog');
    await user.click(screen.getByRole('button', { name: 'Confirmar' }));

    await waitFor(() =>
      expect(api.post).toHaveBeenCalledWith('/properties/sitio-web/reject', { workspaceId: 'ws1', note: undefined })
    );
  });

  it('cerrar con la X no manda nada (gap real de auditoría: ya no hay botón "Cancelar" redundante con la X)', async () => {
    const user = userEvent.setup();
    renderWithQueryClient(
      <ApprovalActionsFab propertyAlias="sitio-web" workspaceId="ws1" onApprove={vi.fn()} />
    );

    await user.click(screen.getByRole('button', { name: 'Acciones' }));
    await user.click(screen.getByRole('button', { name: 'Rechazar' }));
    const dialog = await screen.findByRole('dialog');
    expect(screen.queryByRole('button', { name: 'Cancelar' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Cerrar' }));

    await waitFor(() => expect(dialog).not.toBeInTheDocument());
    expect(api.post).not.toHaveBeenCalled();
  });
});