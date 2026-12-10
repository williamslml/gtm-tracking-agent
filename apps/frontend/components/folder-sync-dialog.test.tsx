/**
 * PLAN carpeta GTM Tracking Agent + Sincronizar, Cambio 3 — casos no cubiertos por la
 * integración en catalog-panel.test.tsx: el estado vacío y el singular del
 * mensaje de limpieza automática.
 */
import { describe, it, expect, vi } from 'vitest';
import { screen } from '@testing-library/react';
import { renderWithQueryClient } from '../test-utils';
import { FolderSyncDialog } from './folder-sync-dialog';

vi.mock('../lib/api-client', () => ({ api: { get: vi.fn(), post: vi.fn(), put: vi.fn() } }));

describe('FolderSyncDialog', () => {
  it('nada limpiado y nada descubierto: mensaje de "todo sincronizado"', async () => {
    renderWithQueryClient(
      <FolderSyncDialog
        open
        onOpenChange={vi.fn()}
        propertyAlias="sitio-web"
        result={{ removedCount: 0, discovered: [] }}
      />
    );

    expect(await screen.findByText('Todo lo de la carpeta del agente ya está sincronizado.')).toBeInTheDocument();
    expect(screen.queryByText(/Se actualizaron/)).not.toBeInTheDocument();
  });

  it('un solo registro limpiado usa el singular', async () => {
    renderWithQueryClient(
      <FolderSyncDialog
        open
        onOpenChange={vi.fn()}
        propertyAlias="sitio-web"
        result={{ removedCount: 1, discovered: [] }}
      />
    );

    expect(await screen.findByText('Se actualizaron 1 registro que ya no existía en GTM.')).toBeInTheDocument();
  });

  it('varios registros limpiados usa el plural', async () => {
    renderWithQueryClient(
      <FolderSyncDialog
        open
        onOpenChange={vi.fn()}
        propertyAlias="sitio-web"
        result={{ removedCount: 3, discovered: [] }}
      />
    );

    expect(await screen.findByText('Se actualizaron 3 registros que ya no existían en GTM.')).toBeInTheDocument();
  });

  it('sin resultado (result null), no renderiza el diálogo', () => {
    renderWithQueryClient(
      <FolderSyncDialog open onOpenChange={vi.fn()} propertyAlias="sitio-web" result={null} />
    );

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});
