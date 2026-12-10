/**
 * Popup de evidencia del Panel de Pendientes — misma data que
 * qa-evidence-dialog.tsx (nada se pierde), controlado externamente
 * (pendingItemId !== null = abierto) con navegación Volver/Ver línea de tiempo.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithQueryClient } from '../test-utils';
import { EntityEvidenceDialog } from './entity-evidence-dialog';
import { api } from '../lib/api-client';
import type { QaResult } from '../lib/types';

vi.mock('../lib/api-client', () => ({ api: { get: vi.fn(), post: vi.fn(), put: vi.fn() } }));

beforeEach(() => {
  vi.clearAllMocks();
});

describe('EntityEvidenceDialog', () => {
  it('cerrado (pendingItemId null), no consulta nada', () => {
    vi.mocked(api.get).mockResolvedValue({} as QaResult);
    renderWithQueryClient(
      <EntityEvidenceDialog pendingItemId={null} propertyAlias="demo" onOpenChange={vi.fn()} onBack={vi.fn()} onOpenDebugView={vi.fn()} />
    );
    expect(api.get).not.toHaveBeenCalled();
  });

  it('abierto, muestra evento esperado, estado, motivo y los datos capturados', async () => {
    const result: QaResult = {
      itemId: 'item-1',
      entityName: 'GA4 - purchase',
      qaStatus: 'approved',
      lastQaResult: { passed: true, expectedEvent: 'purchase', observedDataLayer: [{ event: 'purchase', value: 149.99 }] },
      rejectedAt: null,
      rejectedNote: null,
      qaSpec: null,
    };
    vi.mocked(api.get).mockResolvedValue(result);
    renderWithQueryClient(
      <EntityEvidenceDialog pendingItemId="item-1" propertyAlias="demo" onOpenChange={vi.fn()} onBack={vi.fn()} onOpenDebugView={vi.fn()} />
    );

    expect(await screen.findByText('purchase')).toBeInTheDocument();
    expect(screen.getByText('Aprobado')).toBeInTheDocument();
    expect(screen.getByText('value')).toBeInTheDocument();
    expect(screen.getByText('149.99')).toBeInTheDocument();
  });

  it('con discoveryScreenshot, muestra la foto de referencia con la etiqueta según su origen (nunca evidencia de QA)', async () => {
    const result: QaResult = {
      itemId: 'item-1',
      entityName: 'GA4 - purchase',
      qaStatus: 'approved',
      lastQaResult: { passed: true, expectedEvent: 'purchase', observedDataLayer: [] },
      rejectedAt: null,
      rejectedNote: null,
      qaSpec: null,
      discoveryScreenshot: { screenshot: 'Zm90bw==', capturedAt: '2026-09-11T00:00:00.000Z', source: 'automatic' },
    };
    vi.mocked(api.get).mockResolvedValue(result);
    renderWithQueryClient(
      <EntityEvidenceDialog pendingItemId="item-1" propertyAlias="demo" onOpenChange={vi.fn()} onBack={vi.fn()} onOpenDebugView={vi.fn()} />
    );

    const image = await screen.findByAltText('Elemento marcado al configurar este evento');
    expect(image).toHaveAttribute('src', 'data:image/png;base64,Zm90bw==');
    expect(screen.getByText('Capturada automáticamente al encontrar el elemento.')).toBeInTheDocument();
  });

  it('sin discoveryScreenshot, no muestra ninguna foto de referencia', async () => {
    const result: QaResult = {
      itemId: 'item-1',
      entityName: 'GA4 - purchase',
      qaStatus: 'approved',
      lastQaResult: { passed: true, expectedEvent: 'purchase', observedDataLayer: [] },
      rejectedAt: null,
      rejectedNote: null,
      qaSpec: null,
    };
    vi.mocked(api.get).mockResolvedValue(result);
    renderWithQueryClient(
      <EntityEvidenceDialog pendingItemId="item-1" propertyAlias="demo" onOpenChange={vi.fn()} onBack={vi.fn()} onOpenDebugView={vi.fn()} />
    );

    await screen.findByText('purchase');
    expect(screen.queryByText('Foto de referencia')).not.toBeInTheDocument();
  });

  it('un item rechazado muestra "Rechazado" con prioridad sobre el qaStatus, y la nota del rechazo', async () => {
    const result: QaResult = {
      itemId: 'item-1',
      entityName: 'GA4 - purchase',
      qaStatus: 'in_review',
      lastQaResult: { passed: false, expectedEvent: 'purchase', reason: 'faltó el parámetro', observedDataLayer: [] },
      rejectedAt: new Date().toISOString(),
      rejectedNote: 'falta el parámetro de moneda',
      qaSpec: null,
    };
    vi.mocked(api.get).mockResolvedValue(result);
    renderWithQueryClient(
      <EntityEvidenceDialog pendingItemId="item-1" propertyAlias="demo" onOpenChange={vi.fn()} onBack={vi.fn()} onOpenDebugView={vi.fn()} />
    );

    expect(await screen.findByText('Rechazado')).toBeInTheDocument();
    expect(screen.getByText('falta el parámetro de moneda')).toBeInTheDocument();
    expect(screen.getByText('faltó el parámetro')).toBeInTheDocument();
  });

  it('"Volver" y "Ver línea de tiempo" disparan sus callbacks', async () => {
    const user = userEvent.setup();
    const onBack = vi.fn();
    const onOpenDebugView = vi.fn();
    const result: QaResult = {
      itemId: 'item-1',
      entityName: 'GA4 - purchase',
      qaStatus: 'approved',
      lastQaResult: { passed: true, expectedEvent: 'purchase', observedDataLayer: [] },
      rejectedAt: null,
      rejectedNote: null,
      qaSpec: null,
    };
    vi.mocked(api.get).mockResolvedValue(result);
    renderWithQueryClient(
      <EntityEvidenceDialog pendingItemId="item-1" propertyAlias="demo" onOpenChange={vi.fn()} onBack={onBack} onOpenDebugView={onOpenDebugView} />
    );

    await waitFor(() => screen.getByText('purchase'));
    await user.click(screen.getByRole('button', { name: 'Volver' }));
    expect(onBack).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('button', { name: /Ver línea de tiempo/ }));
    expect(onOpenDebugView).toHaveBeenCalledTimes(1);
  });

  it('manual_required con eventConfig: "Abrir QA manual" abre el link real en una pestaña nueva y deja constancia', async () => {
    const user = userEvent.setup();
    const openSpy = vi.spyOn(window, 'open').mockReturnValue(null);
    const result: QaResult = {
      itemId: 'item-1',
      entityName: 'GA4 - purchase',
      qaStatus: 'manual_required',
      lastQaResult: {
        passed: false,
        expectedEvent: 'purchase',
        reason: 'La automatización no pudo completar esta prueba: bloqueo externo.',
      },
      rejectedAt: null,
      rejectedNote: null,
      qaSpec: {
        baseUrl: 'https://ejemplo.com',
        interactions: [{ type: 'click', selector: '#btn' }],
        expectedEvent: 'purchase',
        eventConfig: { id: 'evt-1', name: 'compra', trigger: 'click', selector: '#btn' },
      },
    };
    vi.mocked(api.get).mockResolvedValue(result);
    // El link ya no se arma en el navegador: lo firma el backend, así que el
    // diálogo lo pide al abrirse (`POST /qa-links`) y el clic solo lo abre.
    vi.mocked(api.post).mockImplementation((async (path: string) =>
      path === '/qa-links'
        ? { link: 'https://ejemplo.com/?tracker_qa=enlace-firmado-por-el-backend', expiresAt: '2026-01-01T00:00:00.000Z' }
        : { recorded: true }) as never);
    renderWithQueryClient(
      <EntityEvidenceDialog pendingItemId="item-1" propertyAlias="demo" onOpenChange={vi.fn()} onBack={vi.fn()} onOpenDebugView={vi.fn()} />
    );

    expect(await screen.findByText('Bloqueado')).toBeInTheDocument();
    const botonQaManual = screen.getByRole('button', { name: 'Abrir QA manual' });
    await waitFor(() => expect(botonQaManual).toBeEnabled());
    await user.click(botonQaManual);

    // El link pedido lleva la config y el evento esperado, nunca se arma local.
    expect(api.post).toHaveBeenCalledWith('/qa-links', {
      propertyAlias: 'demo',
      baseUrl: 'https://ejemplo.com',
      expectedEvent: 'purchase',
      eventConfig: { id: 'evt-1', name: 'compra', trigger: 'click', selector: '#btn' },
    });

    // El link lo abre el propio navegador — nunca corre nada en el servidor.
    expect(openSpy).toHaveBeenCalledTimes(1);
    const [openedUrl] = openSpy.mock.calls[0]!;
    const url = new URL(String(openedUrl));
    expect(url.origin + url.pathname).toBe('https://ejemplo.com/');
    expect(url.searchParams.get('tracker_qa')).toBeTruthy();

    // La ruta HTTP solo deja constancia de quién/cuándo, nunca vuelve a correr Playwright.
    expect(api.post).toHaveBeenCalledWith('/properties/demo/pending-items/item-1/manual-preview-opened');
    openSpy.mockRestore();
  });

  it('manual_required sin eventConfig (item legado): no ofrece el botón de QA manual', async () => {
    const result: QaResult = {
      itemId: 'item-1',
      entityName: 'GA4 - purchase',
      qaStatus: 'manual_required',
      lastQaResult: { passed: false, expectedEvent: 'purchase', reason: 'bloqueo externo' },
      rejectedAt: null,
      rejectedNote: null,
      qaSpec: { baseUrl: 'https://ejemplo.com', interactions: [], expectedEvent: 'purchase' },
    };
    vi.mocked(api.get).mockResolvedValue(result);
    renderWithQueryClient(
      <EntityEvidenceDialog pendingItemId="item-1" propertyAlias="demo" onOpenChange={vi.fn()} onBack={vi.fn()} onOpenDebugView={vi.fn()} />
    );

    expect(await screen.findByText('Bloqueado')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Abrir QA manual' })).not.toBeInTheDocument();
  });

  const manualRequiredResult: QaResult = {
    itemId: 'item-1',
    entityName: 'GA4 - purchase',
    qaStatus: 'manual_required',
    lastQaResult: { passed: false, expectedEvent: 'purchase', reason: 'bloqueo externo' },
    rejectedAt: null,
    rejectedNote: null,
    qaSpec: { baseUrl: 'https://ejemplo.com', interactions: [], expectedEvent: 'purchase' },
  };

  it('approver+: "Aprobar" pide una nota obligatoria y llama a approve-manually', async () => {
    const user = userEvent.setup();
    vi.mocked(api.get).mockImplementation(async (path: string) => {
      if (path.includes('/my-role')) return { role: 'approver' };
      return manualRequiredResult;
    });
    vi.mocked(api.post).mockResolvedValue({ approved: true });
    renderWithQueryClient(
      <EntityEvidenceDialog pendingItemId="item-1" propertyAlias="demo" onOpenChange={vi.fn()} onBack={vi.fn()} onOpenDebugView={vi.fn()} />
    );

    const openForm = await screen.findByRole('button', { name: 'Aprobar' });
    await user.click(openForm);

    const confirmButton = screen.getByRole('button', { name: 'Confirmar aprobación' });
    expect(confirmButton).toBeDisabled(); // sin nota, no se puede confirmar

    await user.type(screen.getByPlaceholderText(/el evento llega bien/), 'El evento llega bien, el bloqueo es del sitio.');
    expect(confirmButton).toBeEnabled();
    await user.click(confirmButton);

    await waitFor(() =>
      expect(api.post).toHaveBeenCalledWith('/properties/demo/pending-items/item-1/approve-manually', {
        note: 'El evento llega bien, el bloqueo es del sitio.',
      })
    );
  });

  it('viewer/editor no ve el botón "Aprobar" (necesita approver+)', async () => {
    vi.mocked(api.get).mockImplementation(async (path: string) => {
      if (path.includes('/my-role')) return { role: 'editor' };
      return manualRequiredResult;
    });
    renderWithQueryClient(
      <EntityEvidenceDialog pendingItemId="item-1" propertyAlias="demo" onOpenChange={vi.fn()} onBack={vi.fn()} onOpenDebugView={vi.fn()} />
    );

    expect(await screen.findByText('Bloqueado')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Aprobar' })).not.toBeInTheDocument();
  });

  it('"Cancelar" en el formulario de aprobación vuelve al botón, sin llamar a la API', async () => {
    const user = userEvent.setup();
    vi.mocked(api.get).mockImplementation(async (path: string) => {
      if (path.includes('/my-role')) return { role: 'approver' };
      return manualRequiredResult;
    });
    renderWithQueryClient(
      <EntityEvidenceDialog pendingItemId="item-1" propertyAlias="demo" onOpenChange={vi.fn()} onBack={vi.fn()} onOpenDebugView={vi.fn()} />
    );

    await user.click(await screen.findByRole('button', { name: 'Aprobar' }));
    await user.type(screen.getByPlaceholderText(/el evento llega bien/), 'motivo');
    await user.click(screen.getByRole('button', { name: 'Cancelar' }));

    expect(screen.queryByRole('button', { name: 'Confirmar aprobación' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Aprobar' })).toBeInTheDocument();
    expect(api.post).not.toHaveBeenCalled();
  });

  it('muestra quién/cuándo abrió el QA manual la última vez, sin afirmar un resultado que nadie verificó automáticamente', async () => {
    vi.mocked(api.get).mockResolvedValue({
      ...manualRequiredResult,
      manualPreviewResult: null,
      manualPreviewAt: '2026-09-01T10:00:00.000Z',
      manualPreviewBy: 'humano@ejemplo.com',
    });
    renderWithQueryClient(
      <EntityEvidenceDialog pendingItemId="item-1" propertyAlias="demo" onOpenChange={vi.fn()} onBack={vi.fn()} onOpenDebugView={vi.fn()} />
    );

    expect(await screen.findByText(/Última vez que se abrió/)).toBeInTheDocument();
    expect(screen.getByText(/humano@ejemplo.com/)).toBeInTheDocument();
    expect(screen.queryByText('El evento llegó al dataLayer')).not.toBeInTheDocument();
    expect(api.post).not.toHaveBeenCalled(); // nunca se disparó nada en esta sesión
  });

  it('un item aprobado manualmente muestra quién/cuándo/por qué, sin importar que el qaStatus ya sea "approved"', async () => {
    const result: QaResult = {
      itemId: 'item-1',
      entityName: 'GA4 - purchase',
      qaStatus: 'approved',
      lastQaResult: { passed: false, expectedEvent: 'purchase', reason: 'bloqueo externo (ya resuelto)' },
      rejectedAt: null,
      rejectedNote: null,
      qaSpec: null,
      manualApprovalNote: 'El evento llega bien, el bloqueo era del sitio.',
      manualApprovedBy: 'approver@ejemplo.com',
      manualApprovedAt: '2026-09-01T12:00:00.000Z',
    };
    vi.mocked(api.get).mockResolvedValue(result);
    renderWithQueryClient(
      <EntityEvidenceDialog pendingItemId="item-1" propertyAlias="demo" onOpenChange={vi.fn()} onBack={vi.fn()} onOpenDebugView={vi.fn()} />
    );

    expect(await screen.findByText('Aprobado manualmente')).toBeInTheDocument();
    expect(screen.getByText(/approver@ejemplo\.com/)).toBeInTheDocument();
    expect(screen.getByText('El evento llega bien, el bloqueo era del sitio.')).toBeInTheDocument();
    // No queda la rama de manual_required — el botón de QA manual ya no tiene sentido acá.
    expect(screen.queryByRole('button', { name: 'Abrir QA manual' })).not.toBeInTheDocument();
  });
});
