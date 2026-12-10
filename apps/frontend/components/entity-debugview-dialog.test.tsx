/**
 * Popup de DebugView — timeline construido con los pasos REALES de
 * `qaSpec.interactions` (nunca timestamps inventados) más el resultado real
 * de la corrida como paso final.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithQueryClient } from '../test-utils';
import { EntityDebugviewDialog } from './entity-debugview-dialog';
import { api } from '../lib/api-client';
import type { QaResult } from '../lib/types';

vi.mock('../lib/api-client', () => ({ api: { get: vi.fn(), post: vi.fn(), put: vi.fn() } }));

beforeEach(() => {
  vi.clearAllMocks();
});

function baseResult(overrides: Partial<QaResult> = {}): QaResult {
  return {
    itemId: 'item-1',
    entityName: 'GA4 - purchase',
    qaStatus: 'approved',
    lastQaResult: { passed: true, expectedEvent: 'purchase', observedDataLayer: [] },
    rejectedAt: null,
    rejectedNote: null,
    qaSpec: { baseUrl: 'https://ejemplo.com/checkout', interactions: [{ type: 'goto', url: '/checkout' }, { type: 'click', selector: '#comprar' }], expectedEvent: 'purchase' },
    ...overrides,
  };
}

describe('EntityDebugviewDialog', () => {
  it('lista los pasos reales de qaSpec.interactions, en orden, con su etiqueta legible', async () => {
    vi.mocked(api.get).mockResolvedValue(baseResult());
    renderWithQueryClient(<EntityDebugviewDialog pendingItemId="item-1" onOpenChange={vi.fn()} onBack={vi.fn()} />);

    expect(await screen.findByText('Ir a /checkout')).toBeInTheDocument();
    expect(screen.getByText('Clic en #comprar')).toBeInTheDocument();
    expect(screen.getByText('El evento llegó')).toBeInTheDocument();
    expect(screen.getByText('3 pasos registrados')).toBeInTheDocument();
  });

  it('un item en revisión muestra el paso final con el motivo real, no un texto genérico', async () => {
    vi.mocked(api.get).mockResolvedValue(
      baseResult({ qaStatus: 'in_review', lastQaResult: { passed: false, expectedEvent: 'purchase', reason: 'el selector nunca apareció' } })
    );
    renderWithQueryClient(<EntityDebugviewDialog pendingItemId="item-1" onOpenChange={vi.fn()} onBack={vi.fn()} />);

    expect(await screen.findByText('En revisión')).toBeInTheDocument();
    expect(screen.getByText('el selector nunca apareció')).toBeInTheDocument();
  });

  it('un item rechazado muestra el paso final como rechazo', async () => {
    vi.mocked(api.get).mockResolvedValue(baseResult({ rejectedAt: new Date().toISOString(), rejectedNote: 'falta moneda' }));
    renderWithQueryClient(<EntityDebugviewDialog pendingItemId="item-1" onOpenChange={vi.fn()} onBack={vi.fn()} />);

    expect(await screen.findByText('Rechazado')).toBeInTheDocument();
    expect(screen.getByText('falta moneda')).toBeInTheDocument();
  });

  it('sin qaSpec (legado o sin corrida), muestra el estado vacío en vez de inventar pasos', async () => {
    vi.mocked(api.get).mockResolvedValue(baseResult({ qaSpec: null }));
    renderWithQueryClient(<EntityDebugviewDialog pendingItemId="item-1" onOpenChange={vi.fn()} onBack={vi.fn()} />);

    expect(await screen.findByText('Todavía no hay datos de esta corrida.')).toBeInTheDocument();
  });

  it('un item aprobado manualmente NUNCA dice "El evento llegó" (nunca lo confirmó Playwright)', async () => {
    vi.mocked(api.get).mockResolvedValue(
      baseResult({
        qaStatus: 'approved',
        manualApprovedAt: '2026-09-01T12:00:00.000Z',
        manualApprovedBy: 'approver@ejemplo.com',
        manualApprovalNote: 'El bloqueo era del sitio, no del tag.',
      })
    );
    renderWithQueryClient(<EntityDebugviewDialog pendingItemId="item-1" onOpenChange={vi.fn()} onBack={vi.fn()} />);

    expect(await screen.findByText('Aprobado manualmente')).toBeInTheDocument();
    expect(screen.getByText('El bloqueo era del sitio, no del tag.')).toBeInTheDocument();
    expect(screen.queryByText('El evento llegó')).not.toBeInTheDocument();
  });

  it('un preview manual corrido queda como su propio paso, antes del resultado final', async () => {
    vi.mocked(api.get).mockResolvedValue(
      baseResult({
        qaStatus: 'manual_required',
        lastQaResult: { passed: false, expectedEvent: 'purchase', reason: 'bloqueo externo' },
        manualPreviewAt: '2026-09-01T10:00:00.000Z',
        manualPreviewBy: 'humano@ejemplo.com',
        manualPreviewResult: { passed: true, expectedEvent: 'purchase', observedDataLayer: [{ event: 'purchase' }] },
      })
    );
    renderWithQueryClient(<EntityDebugviewDialog pendingItemId="item-1" onOpenChange={vi.fn()} onBack={vi.fn()} />);

    expect(await screen.findByText('El evento llegó al dataLayer')).toBeInTheDocument();
    expect(screen.getByText('humano@ejemplo.com')).toBeInTheDocument();
    expect(screen.getByText('Bloqueado')).toBeInTheDocument(); // el resultado final sigue siendo el de la automatización
  });

  it('"Volver" dispara el callback', async () => {
    const user = userEvent.setup();
    const onBack = vi.fn();
    vi.mocked(api.get).mockResolvedValue(baseResult());
    renderWithQueryClient(<EntityDebugviewDialog pendingItemId="item-1" onOpenChange={vi.fn()} onBack={onBack} />);

    await waitFor(() => screen.getByText('Línea de tiempo'));
    await user.click(screen.getByRole('button', { name: 'Volver' }));
    expect(onBack).toHaveBeenCalledTimes(1);
  });
});
