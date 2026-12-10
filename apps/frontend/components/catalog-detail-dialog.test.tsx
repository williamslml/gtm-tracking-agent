/**
 * Detalle completo de una fila del catálogo (REQUIREMENTS.md "⑤"): tag,
 * trigger, condición, parámetros y evidencia de QA. `extractPendingItemId`
 * (regex sobre qaEvidenceUrl) es la única lógica no trivial acá — si deja de
 * matchear la forma real de la URL, el botón de evidencia desaparece en
 * silencio.
 *
 * La evidencia de QA ("Ver detalle de validación") es una SEGUNDA VISTA del
 * mismo dialog (pedido explícito: "no debería abrir otro popup encima,
 * debería abrir ahí mismo con un botón de retroceder"), nunca un dialog
 * anidado — por eso sus tests viven acá, no en un archivo separado: ya no
 * existe como componente standalone con su propio trigger.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithQueryClient } from '../test-utils';
import { CatalogDetailDialog } from './catalog-detail-dialog';
import { api } from '../lib/api-client';
import type { CatalogRow, PropertyRole, QaResult } from '../lib/types';

const { routerPush } = vi.hoisted(() => ({ routerPush: vi.fn() }));
vi.mock('next/navigation', () => ({
  usePathname: () => '/catalog',
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ replace: vi.fn(), push: routerPush }),
}));
vi.mock('../lib/api-client', () => ({ api: { get: vi.fn(), post: vi.fn(), put: vi.fn() } }));

function row(overrides: Partial<CatalogRow> = {}): CatalogRow {
  return {
    id: 'row-1',
    propertyAlias: 'sitio-web',
    eventName: 'generate_lead',
    tagName: '[Agent] GA4 - generate_lead',
    tagType: 'gaawe',
    triggerName: '[Agent] Click CTA',
    triggerType: 'click',
    triggerCondition: 'Click ID igual a cta-recarga',
    triggerConditionDetail: null,
    parameters: [{ name: 'monto', source: 'dataLayer', type: 'number' }],
    status: 'active',
    containerVersionId: 'v5',
    publishedAt: new Date('2026-01-01').toISOString(),
    approvedBy: 'ana@ejemplo.com',
    qaEvidenceUrl: '/api/pending-items/item-123/qa-result',
    ...overrides,
  };
}

/** CatalogEventDetail pide event-contracts y my-role — sin mockear cada path, api.get() (vi.fn() sin implementación) devuelve undefined en vez de una promesa y react-query explota en el render. */
function setupApiMocks(role: PropertyRole | null = null) {
  vi.mocked(api.get).mockImplementation(async (path: string) => {
    if (path.includes('/my-role')) return { role };
    return [];
  });
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('CatalogDetailDialog', () => {
  it('no renderiza contenido cuando no hay fila seleccionada', () => {
    setupApiMocks();
    renderWithQueryClient(<CatalogDetailDialog row={null} onOpenChange={vi.fn()} />);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('muestra el detalle completo de la fila', async () => {
    setupApiMocks();
    renderWithQueryClient(<CatalogDetailDialog row={row()} onOpenChange={vi.fn()} />);

    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('generate_lead');
    expect(dialog).toHaveTextContent('[Agent] GA4 - generate_lead');
    expect(dialog).toHaveTextContent('[Agent] Click CTA');
    expect(dialog).toHaveTextContent('Click ID igual a cta-recarga');
    expect(dialog).toHaveTextContent('monto');
  });

  describe('validación en el sitio', () => {
    const health = {
      status: 'fallido' as const,
      possibleFalseAlarm: false,
      reason: 'El elemento ya no existe en la página o cambió.',
      lastAttemptOutcome: 'failed' as const,
      lastOutcome: 'failed' as const,
      lastValidatedAt: new Date(Date.now() - 2 * 24 * 3600_000).toISOString(),
      lastAttemptAt: new Date(Date.now() - 2 * 24 * 3600_000).toISOString(),
      lastCheckedVia: 'datalayer' as const,
      frequencyHours: 24,
      frequencyOverride: null,
      ga4Status: null,
      queued: false,
      correctionStartedAt: null,
    };

    function mockWithHistory(role: PropertyRole | null) {
      vi.mocked(api.get).mockImplementation(async (path: string) => {
        if (path.includes('/my-role')) return { role };
        if (path.endsWith('/catalog/row-1/validations')) {
          return [
            {
              id: 'v1',
              catalogEventId: 'row-1',
              propertyAlias: 'sitio-web',
              trigger: 'scheduled',
              requestedBy: null,
              startedAt: health.lastAttemptAt,
              finishedAt: health.lastAttemptAt,
              outcome: 'failed',
              reason: health.reason,
              checkedVia: 'datalayer',
              evidence: { pageUrl: 'https://ejemplo.com/', observedEvents: [], platformHits: [], pageErrors: [], failedRequests: [], technicalDetail: 'waiting for locator' },
              possibleFalseAlarm: false,
            },
          ];
        }
        return [];
      });
    }

    it('muestra estado, última validación, motivo y evidencia; un editor puede validar y corregir', async () => {
      mockWithHistory('editor');
      vi.mocked(api.post).mockResolvedValue({ queued: 1, alreadyQueued: 0, skipped: 0 });
      const user = userEvent.setup();
      renderWithQueryClient(<CatalogDetailDialog row={row({ health })} onOpenChange={vi.fn()} />);
      const section = await screen.findByRole('region', { name: 'Validación en el sitio' });
      expect(section).toHaveTextContent('Fallido');
      expect(section).toHaveTextContent('Última validación: hace 2 días');
      expect(section).toHaveTextContent('El elemento ya no existe en la página o cambió.');
      expect(await within(section).findByText('Evidencia de la última validación')).toBeInTheDocument();
      await user.click(await within(section).findByRole('button', { name: 'Volver a validar' }));
      await waitFor(() => expect(api.post).toHaveBeenCalledWith('/properties/sitio-web/catalog/validations', { ids: ['row-1'] }));
      expect(within(section).getByRole('button', { name: 'Corregir' })).toBeInTheDocument();
    });

    it('un lector ve el estado pero no las acciones', async () => {
      mockWithHistory('viewer');
      renderWithQueryClient(<CatalogDetailDialog row={row({ health })} onOpenChange={vi.fn()} />);
      const section = await screen.findByRole('region', { name: 'Validación en el sitio' });
      expect(section).toHaveTextContent('Fallido');
      expect(within(section).queryByRole('button', { name: 'Volver a validar' })).not.toBeInTheDocument();
    });
  });

  it('con qaEvidenceUrl válido, ofrece ver la evidencia de QA', async () => {
    setupApiMocks();
    renderWithQueryClient(<CatalogDetailDialog row={row()} onOpenChange={vi.fn()} />);
    await screen.findByRole('dialog');
    expect(screen.getByRole('button', { name: 'Ver detalle de validación' })).toBeInTheDocument();
  });

  it('sin qaEvidenceUrl, no ofrece ver evidencia de QA', async () => {
    setupApiMocks();
    renderWithQueryClient(<CatalogDetailDialog row={row({ qaEvidenceUrl: null })} onOpenChange={vi.fn()} />);
    await screen.findByRole('dialog');
    expect(screen.queryByRole('button', { name: 'Ver detalle de validación' })).not.toBeInTheDocument();
  });

  it('sin parámetros, muestra un mensaje en vez de una tabla vacía', async () => {
    setupApiMocks();
    renderWithQueryClient(<CatalogDetailDialog row={row({ parameters: [] })} onOpenChange={vi.fn()} />);
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('No envía datos adicionales.')).toBeInTheDocument();
  });

  it('con description en el parámetro, el popup la muestra tal cual', async () => {
    setupApiMocks();
    const user = userEvent.setup();
    renderWithQueryClient(
      <CatalogDetailDialog
        row={row({
          parameters: [{ name: 'monto', source: 'dataLayer', type: 'number', description: 'Monto de la compra.' }],
        })}
        onOpenChange={vi.fn()}
      />
    );

    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: /monto/i }));

    await waitFor(() => expect(screen.getByText('Monto de la compra.')).toBeInTheDocument());
  });

  it('sin description en el parámetro, el popup avisa que no hay una disponible', async () => {
    setupApiMocks();
    const user = userEvent.setup();
    renderWithQueryClient(<CatalogDetailDialog row={row()} onOpenChange={vi.fn()} />);

    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: /monto/i }));

    await waitFor(() => expect(screen.getByText('Sin descripción disponible.')).toBeInTheDocument());
  });

  it('sin rol editor+, no ofrece agregar/editar la descripción', async () => {
    setupApiMocks('viewer');
    const user = userEvent.setup();
    renderWithQueryClient(<CatalogDetailDialog row={row()} onOpenChange={vi.fn()} />);

    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: /monto/i }));

    await screen.findByText('Sin descripción disponible.');
    expect(screen.queryByRole('button', { name: 'Agregar descripción' })).not.toBeInTheDocument();
  });

  it('con rol editor+, agrega una descripción nueva', async () => {
    setupApiMocks('editor');
    vi.mocked(api.put).mockResolvedValue(
      row({ parameters: [{ name: 'monto', source: 'dataLayer', type: 'number', description: 'Monto de la compra.' }] })
    );
    const user = userEvent.setup();
    renderWithQueryClient(<CatalogDetailDialog row={row()} onOpenChange={vi.fn()} />);

    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: /monto/i }));
    await user.click(await screen.findByRole('button', { name: 'Agregar descripción' }));

    const textarea = screen.getByPlaceholderText('Describe qué representa este parámetro…');
    const guardar = screen.getByRole('button', { name: 'Guardar' });
    expect(guardar).toBeDisabled();

    await user.type(textarea, 'Monto de la compra.');
    expect(guardar).not.toBeDisabled();
    await user.click(guardar);

    await waitFor(() =>
      expect(api.put).toHaveBeenCalledWith('/properties/sitio-web/catalog/row-1/parameters/monto', {
        description: 'Monto de la compra.',
      })
    );
  });

  it('con rol editor+ y una descripción ya existente, ofrece "Editar" en vez de "Agregar descripción"', async () => {
    setupApiMocks('admin');
    const user = userEvent.setup();
    renderWithQueryClient(
      <CatalogDetailDialog
        row={row({
          parameters: [{ name: 'monto', source: 'dataLayer', type: 'number', description: 'Monto de la compra.' }],
        })}
        onOpenChange={vi.fn()}
      />
    );

    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: /monto/i }));

    await screen.findByRole('button', { name: 'Editar' });
    expect(screen.queryByRole('button', { name: 'Eliminar' })).not.toBeInTheDocument();
  });

  describe('"Ver detalle de validación" — vista de evidencia dentro del MISMO dialog', () => {
    function setupApiMocksWithQa(qaResult: QaResult, role: PropertyRole | null = null) {
      vi.mocked(api.get).mockImplementation(async (path: string) => {
        if (path.includes('/my-role')) return { role };
        if (path.includes('/qa-result')) return qaResult;
        return [];
      });
    }

    it('no dispara la consulta de QA hasta que se entra a la vista de evidencia', async () => {
      setupApiMocksWithQa({
        itemId: 'item-123',
        entityName: '[Agent] GA4 - generate_lead',
        qaStatus: 'approved',
        lastQaResult: { passed: true, expectedEvent: 'generate_lead', observedDataLayer: [] },
        rejectedAt: null,
        rejectedNote: null,
      });
      renderWithQueryClient(<CatalogDetailDialog row={row()} onOpenChange={vi.fn()} />);
      await screen.findByRole('dialog');

      expect(api.get).not.toHaveBeenCalledWith(expect.stringContaining('/qa-result'));
    });

    it('al entrar, muestra el resultado SIN abrir un segundo dialog, y "Volver" regresa al detalle', async () => {
      setupApiMocksWithQa({
        itemId: 'item-123',
        entityName: '[Agent] GA4 - generate_lead',
        qaStatus: 'approved',
        lastQaResult: {
          passed: true,
          expectedEvent: 'generate_lead',
          observedDataLayer: [{ event: 'generate_lead', monto: 100 }],
        },
        rejectedAt: null,
        rejectedNote: null,
      });
      const user = userEvent.setup();
      renderWithQueryClient(<CatalogDetailDialog row={row()} onOpenChange={vi.fn()} />);
      const dialog = await screen.findByRole('dialog');

      await user.click(within(dialog).getByRole('button', { name: 'Ver detalle de validación' }));

      await waitFor(() => expect(api.get).toHaveBeenCalledWith('/pending-items/item-123/qa-result'));
      expect(screen.getAllByRole('dialog')).toHaveLength(1); // nunca un segundo dialog anidado
      expect(within(dialog).getByText('Detalle de validación')).toBeInTheDocument();
      expect(within(dialog).getByText('Aprobado')).toBeInTheDocument();
      expect(within(dialog).getByText('monto')).toBeInTheDocument();
      expect(within(dialog).getByText('100')).toBeInTheDocument();

      await user.click(within(dialog).getByRole('button', { name: 'Volver' }));

      expect(within(dialog).getByText('generate_lead')).toBeInTheDocument();
      expect(within(dialog).getByRole('button', { name: 'Ver detalle de validación' })).toBeInTheDocument();
    });

    it('con discoveryScreenshot, muestra la foto de referencia con la etiqueta según su origen (nunca evidencia de QA)', async () => {
      setupApiMocksWithQa({
        itemId: 'item-123',
        entityName: '[Agent] GA4 - generate_lead',
        qaStatus: 'approved',
        lastQaResult: { passed: true, expectedEvent: 'generate_lead', observedDataLayer: [] },
        rejectedAt: null,
        rejectedNote: null,
        discoveryScreenshot: { screenshot: 'Zm90bw==', capturedAt: '2026-09-11T00:00:00.000Z', source: 'manual' },
      });
      const user = userEvent.setup();
      renderWithQueryClient(<CatalogDetailDialog row={row()} onOpenChange={vi.fn()} />);
      const dialog = await screen.findByRole('dialog');

      await user.click(within(dialog).getByRole('button', { name: 'Ver detalle de validación' }));
      await waitFor(() => expect(api.get).toHaveBeenCalledWith('/pending-items/item-123/qa-result'));

      const image = within(dialog).getByAltText('Elemento marcado al configurar este evento');
      expect(image).toHaveAttribute('src', 'data:image/png;base64,Zm90bw==');
      expect(within(dialog).getByText('Capturada manualmente al marcar el elemento.')).toBeInTheDocument();
    });

    it('sin discoveryScreenshot, no muestra ninguna foto de referencia', async () => {
      setupApiMocksWithQa({
        itemId: 'item-123',
        entityName: '[Agent] GA4 - generate_lead',
        qaStatus: 'approved',
        lastQaResult: { passed: true, expectedEvent: 'generate_lead', observedDataLayer: [] },
        rejectedAt: null,
        rejectedNote: null,
      });
      const user = userEvent.setup();
      renderWithQueryClient(<CatalogDetailDialog row={row()} onOpenChange={vi.fn()} />);
      const dialog = await screen.findByRole('dialog');

      await user.click(within(dialog).getByRole('button', { name: 'Ver detalle de validación' }));
      await waitFor(() => expect(api.get).toHaveBeenCalledWith('/pending-items/item-123/qa-result'));

      expect(within(dialog).queryByText('Foto de referencia')).not.toBeInTheDocument();
    });

    it('cuando está en revisión, muestra "Requiere revisión" (label local de esta sección) con su motivo', async () => {
      setupApiMocksWithQa({
        itemId: 'item-123',
        entityName: '[Agent] GA4 - add_to_cart',
        qaStatus: 'in_review',
        lastQaResult: {
          passed: false,
          expectedEvent: 'add_to_cart',
          reason: 'El selector siguió sin encontrar el elemento tras 3 intentos.',
          observedDataLayer: [],
        },
        rejectedAt: null,
        rejectedNote: null,
      });
      const user = userEvent.setup();
      renderWithQueryClient(<CatalogDetailDialog row={row()} onOpenChange={vi.fn()} />);
      const dialog = await screen.findByRole('dialog');

      await user.click(within(dialog).getByRole('button', { name: 'Ver detalle de validación' }));

      await screen.findByText('En revisión');
      expect(screen.getByText('Motivo')).toBeInTheDocument();
      expect(
        screen.getByText('El selector siguió sin encontrar el elemento tras 3 intentos.')
      ).toBeInTheDocument();
      expect(screen.getByText('No se capturó ningún dato.')).toBeInTheDocument();
    });

    it('un item rechazado muestra "Rechazado" y la nota del rechazo, sobre cualquier qaStatus', async () => {
      setupApiMocksWithQa({
        itemId: 'item-123',
        entityName: 'dlv - referencia_paquete',
        qaStatus: 'pending',
        lastQaResult: null,
        rejectedAt: '2026-09-05T12:00:00.000Z',
        rejectedNote: 'Falta mapear el parámetro "referencia" antes de publicar.',
      });
      const user = userEvent.setup();
      renderWithQueryClient(<CatalogDetailDialog row={row()} onOpenChange={vi.fn()} />);
      const dialog = await screen.findByRole('dialog');

      await user.click(within(dialog).getByRole('button', { name: 'Ver detalle de validación' }));

      await screen.findByText('Rechazado');
      expect(screen.getByText('Nota del rechazo')).toBeInTheDocument();
      expect(screen.getByText('Falta mapear el parámetro "referencia" antes de publicar.')).toBeInTheDocument();
    });

    it('un item pausado (o sin QA) se muestra como "Pendiente", no como un 5º estado', async () => {
      setupApiMocksWithQa({
        itemId: 'item-123',
        entityName: 'GA4 - campaign_clicks',
        qaStatus: 'paused',
        lastQaResult: null,
        rejectedAt: null,
        rejectedNote: null,
      });
      const user = userEvent.setup();
      renderWithQueryClient(<CatalogDetailDialog row={row()} onOpenChange={vi.fn()} />);
      const dialog = await screen.findByRole('dialog');

      await user.click(within(dialog).getByRole('button', { name: 'Ver detalle de validación' }));

      await screen.findByText('Todavía no se validó este evento.');
      expect(screen.queryByText('Pausado')).not.toBeInTheDocument();
    });

    it('un item aprobado manualmente muestra "Aprobado manualmente" (no el genérico "Aprobado"), con quién y la nota', async () => {
      setupApiMocksWithQa({
        itemId: 'item-123',
        entityName: 'GA4 - campaign_clicks',
        qaStatus: 'approved',
        lastQaResult: { passed: false, expectedEvent: 'campaign_clicks', reason: 'bloqueo externo (ya resuelto)' },
        rejectedAt: null,
        rejectedNote: null,
        manualApprovalNote: 'El bloqueo era del sitio, no del tag.',
        manualApprovedBy: 'approver@ejemplo.com',
        manualApprovedAt: '2026-09-01T12:00:00.000Z',
      });
      const user = userEvent.setup();
      renderWithQueryClient(<CatalogDetailDialog row={row()} onOpenChange={vi.fn()} />);
      const dialog = await screen.findByRole('dialog');

      await user.click(within(dialog).getByRole('button', { name: 'Ver detalle de validación' }));

      await waitFor(() => expect(screen.getAllByText('Aprobado manualmente')).toHaveLength(2)); // badge de Estado + bloque de nota
      expect(screen.getByText('approver@ejemplo.com')).toBeInTheDocument();
      expect(screen.getByText('El bloqueo era del sitio, no del tag.')).toBeInTheDocument();
    });

    it('si la consulta de QA falla, muestra el error con "Reintentar"', async () => {
      const errorMessage = 'No hay resultado de QA para "item-123"';
      vi.mocked(api.get).mockImplementation(async (path: string) => {
        if (path.includes('/my-role')) return { role: null };
        if (path.includes('/qa-result')) throw new Error(errorMessage);
        return [];
      });
      const user = userEvent.setup();
      renderWithQueryClient(<CatalogDetailDialog row={row()} onOpenChange={vi.fn()} />);
      const dialog = await screen.findByRole('dialog');

      await user.click(within(dialog).getByRole('button', { name: 'Ver detalle de validación' }));

      await screen.findByText(errorMessage);
      expect(screen.getByRole('button', { name: 'Reintentar' })).toBeInTheDocument();
    });
  });
});
