/**
 * Estados del SDK para el contenedor receptor de un par (ver
 * apps/backend/src/gtm/tracking-sdk-hub.ts): «No aplica» sin «Verificar SDK»,
 * y aviso con explicación cuando el receptor ya tiene el SDK publicado.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithQueryClient } from '../test-utils';
import { PropertyInfoDialog } from './property-info-dialog';
import { api } from '../lib/api-client';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() } }));
vi.mock('../lib/api-client', () => ({ api: { get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn() } }));

const PROPERTY = { alias: 'receptor', accountId: 'acc', containerId: 'cont', baseUrl: 'https://sitio.com', description: null };

function mockSdkStatus(status: unknown) {
  vi.mocked(api.get).mockImplementation(async (path: string) => {
    if (path === '/properties/receptor/sdk-install') return status;
    return [];
  });
}

beforeEach(() => {
  vi.mocked(api.get).mockReset();
  vi.mocked(api.post).mockReset();
});

describe('PropertyInfoDialog: SDK en el contenedor receptor', () => {
  it('not-needed-hub: muestra «No aplica» y oculta «Sincronizar el SDK»', async () => {
    mockSdkStatus({ status: 'not-needed-hub' });
    renderWithQueryClient(<PropertyInfoDialog property={PROPERTY} isOrgAdmin onOpenChange={() => {}} />);

    expect(await screen.findByText('No aplica: esta propiedad tiene el rol distribuidor y recibe los eventos del constructor.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Sincronizar el SDK' })).not.toBeInTheDocument();
  });

  it('installed-on-hub: avisa y explica que se quita por el flujo normal, sin acción automática', async () => {
    mockSdkStatus({ status: 'installed-on-hub', tagId: 'tag-sdk' });
    renderWithQueryClient(<PropertyInfoDialog property={PROPERTY} isOrgAdmin onOpenChange={() => {}} />);

    expect(await screen.findByRole('alert')).toHaveTextContent('tiene el SDK publicado');
    expect(screen.queryByRole('button', { name: 'Sincronizar el SDK' })).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Ver cómo quitarlo' }));
    expect(screen.getByText(/pasa por Pendientes y Aprobación/)).toBeInTheDocument();
    await waitFor(() => expect(api.post).not.toHaveBeenCalled());
  });

  it('propiedad normal: sigue ofreciendo «Sincronizar el SDK»', async () => {
    mockSdkStatus({ status: 'not-installed' });
    renderWithQueryClient(<PropertyInfoDialog property={PROPERTY} isOrgAdmin onOpenChange={() => {}} />);

    expect(await screen.findByRole('button', { name: 'Sincronizar el SDK' })).toBeInTheDocument();
  });
});
