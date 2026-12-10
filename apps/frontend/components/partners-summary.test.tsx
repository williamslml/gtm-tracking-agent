/**
 * Pill de Plataformas en el detalle de la propiedad: mismo estilo que el del
 * SDK (texto normal, hover subrayado, centrado), punto verde/rojo según haya
 * conexiones activas, e ícono de sincronizar.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithQueryClient } from '../test-utils';
import { PartnersSummary } from './partners-summary';

function jsonResponse(body: unknown) {
  return { ok: true, status: 200, text: async () => JSON.stringify(body) };
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('PartnersSummary', () => {
  it('dice siempre "Plataformas" y el punto es verde si hay al menos una activa', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        jsonResponse({ consents: [{ revokedAt: null }, { revokedAt: null }, { revokedAt: '2026-01-01' }] })
      )
    );

    renderWithQueryClient(<PartnersSummary propertyAlias="sitio-web" onOpenPartners={vi.fn()} />);

    const pill = await screen.findByRole('button', { name: 'Plataformas' });
    expect(pill.textContent).toBe('Plataformas');
    expect(pill.closest('span')?.innerHTML).toContain('bg-success');
  });

  it('con 0 activas el punto es rojo y abre Plataformas al hacer clic', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(jsonResponse({ consents: [{ revokedAt: 'x' }] }))
    );
    const onOpenPartners = vi.fn();

    renderWithQueryClient(<PartnersSummary propertyAlias="sitio-web" onOpenPartners={onOpenPartners} />);
    const label = await screen.findByRole('button', { name: 'Plataformas' });

    expect(label.className).toContain('hover:underline');
    expect(label.closest('span')?.innerHTML).toContain('bg-destructive');
    await userEvent.click(label);
    expect(onOpenPartners).toHaveBeenCalled();
  });

  it('tiene el ícono de sincronizar, que refresca la consulta', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ consents: [{ revokedAt: null }] }));
    vi.stubGlobal('fetch', fetchMock);

    renderWithQueryClient(<PartnersSummary propertyAlias="sitio-web" onOpenPartners={vi.fn()} />);
    const sync = await screen.findByRole('button', { name: 'Sincronizar las plataformas' });

    const callsBefore = fetchMock.mock.calls.length;
    await userEvent.click(sync);
    expect(fetchMock.mock.calls.length).toBeGreaterThan(callsBefore);
  });
});

