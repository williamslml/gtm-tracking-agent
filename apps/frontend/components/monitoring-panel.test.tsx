/**
 * "Monitoreo" (Fase 3) — pantalla de solo
 * lectura sobre `GET /ga4/health` (cross-propiedad), `GET
 * /properties/:alias/ga4/health` (detalle) y `GET
 * .../ga4/health/trend` (serie de un evento). `api.get` se mockea
 * distinguiendo por URL, ya que las 3 rutas comparten el mismo cliente.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithQueryClient } from '../test-utils';
import { MonitoringPanel } from './monitoring-panel';
import { api } from '../lib/api-client';
import type { Ga4OverviewEntry, Ga4PropertyHealth } from '../hooks/use-ga4-monitoring';

vi.mock('../lib/api-client', () => ({ api: { get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn() } }));
vi.mock('next/navigation', () => ({
  usePathname: () => '/',
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
}));

function mockGet(routes: {
  overview?: Ga4OverviewEntry[];
  health?: Record<string, Ga4PropertyHealth | null>;
  trend?: unknown[];
}) {
  vi.mocked(api.get).mockImplementation((path: string) => {
    if (path === '/ga4/health') return Promise.resolve(routes.overview ?? []);
    if (path.includes('/health/trend')) return Promise.resolve(routes.trend ?? []);
    const match = path.match(/^\/properties\/([^/]+)\/ga4\/health$/);
    if (match) return Promise.resolve(routes.health?.[match[1]!] ?? null);
    return Promise.reject(new Error(`ruta no mockeada: ${path}`));
  });
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('MonitoringPanel', () => {
  it('sin ninguna propiedad con mapeo GA4, muestra el estado vacío', async () => {
    mockGet({ overview: [] });
    renderWithQueryClient(<MonitoringPanel />);
    await screen.findByText(/Ninguna propiedad tiene todavía una propiedad de GA4 conectada/);
  });

  it('lista propiedades con su estado de vínculo y conteos por severidad', async () => {
    mockGet({
      overview: [
        {
          propertyAlias: 'tienda-online',
          linkState: 'active',
          collectorStale: false,
          dateHour: '2026091117',
          criticalCount: 1,
          attentionCount: 0,
          growthCount: 0,
          outOfSetCount: 0,
        },
      ],
      health: {
        'tienda-online': {
          propertyAlias: 'tienda-online',
          linkState: 'active',
          dateHour: '2026091117',
          collectorStale: false,
          events: [
            {
              eventName: 'purchase',
              count: 2,
              previousCount: 100,
              variationPct: -98,
              status: 'caido',
              anomalousRise: false,
              severity: 'critical',
              outOfSetByCapacity: false,
            },
          ],
        },
      },
    });
    renderWithQueryClient(<MonitoringPanel />);
    await screen.findByText('tienda-online');
    expect(screen.getByText('Conectada')).toBeInTheDocument();
    expect(screen.getByText('1 fallidos')).toBeInTheDocument();
    // Detalle de la primera propiedad se carga automáticamente (activeAlias por default).
    await screen.findByText('purchase');
    expect(screen.getByText('Fallido')).toBeInTheDocument();
  });

  it('una alerta de un evento publicado ofrece «Volver a validar» y «Corregir», y muestra «Pendiente» si ya se corrige', async () => {
    const overview = [
      { propertyAlias: 'tienda-online', linkState: 'active' as const, collectorStale: false, dateHour: '2026091117', criticalCount: 1, attentionCount: 0, growthCount: 0, outOfSetCount: 0 },
    ];
    const healthView = {
      propertyAlias: 'tienda-online',
      linkState: 'active' as const,
      dateHour: '2026091117',
      collectorStale: false,
      events: [
        { eventName: 'purchase', count: 0, previousCount: 100, variationPct: -100, status: 'caido' as const, anomalousRise: false, severity: 'critical' as const, outOfSetByCapacity: false },
      ],
    };
    const catalogRow = {
      id: 'evt-1',
      propertyAlias: 'tienda-online',
      eventName: 'purchase',
      tagName: 'GA4 purchase',
      tagType: null,
      triggerName: 'Compra',
      triggerType: null,
      triggerCondition: 'customEvent',
      triggerConditionDetail: null,
      parameters: [],
      status: 'active',
      containerVersionId: '3',
      publishedAt: '2026-09-01T00:00:00Z',
      approvedBy: 'ana@ejemplo.com',
      qaEvidenceUrl: null,
      health: {
        status: 'fallido', possibleFalseAlarm: false, reason: null, lastAttemptOutcome: null, lastOutcome: null, lastValidatedAt: null,
        lastAttemptAt: null, lastCheckedVia: null, frequencyHours: 24, frequencyOverride: null, ga4Status: 'caido', queued: false, correctionStartedAt: null,
      },
    };
    let rowStatus = 'fallido';
    vi.mocked(api.get).mockImplementation((path: string) => {
      if (path === '/ga4/health') return Promise.resolve(overview);
      if (path === '/properties/tienda-online/ga4/health') return Promise.resolve(healthView);
      if (path.startsWith('/catalog')) return Promise.resolve([{ ...catalogRow, health: { ...catalogRow.health, status: rowStatus } }]);
      if (path.endsWith('/my-role')) return Promise.resolve({ role: 'editor' });
      return Promise.reject(new Error(`ruta no mockeada: ${path}`));
    });
    vi.mocked(api.post).mockResolvedValue({ queued: 1, alreadyQueued: 0, skipped: 0 });
    const user = userEvent.setup();
    const { unmount } = renderWithQueryClient(<MonitoringPanel />);

    await user.click(await screen.findByRole('button', { name: 'Volver a validar' }));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith('/properties/tienda-online/catalog/validations', { ids: ['evt-1'] }));
    expect(screen.getByRole('button', { name: 'Corregir' })).toBeInTheDocument();
    unmount();

    rowStatus = 'pendiente';
    renderWithQueryClient(<MonitoringPanel />);
    expect(await screen.findByText('Pendiente')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Corregir' })).not.toBeInTheDocument();
  });

  it('propiedad sin mapeo GA4 en el detalle (health null) muestra el mensaje correspondiente', async () => {
    mockGet({
      overview: [
        {
          propertyAlias: 'landing-campanas',
          linkState: 'warning',
          collectorStale: true,
          dateHour: '2026091117',
          criticalCount: 0,
          attentionCount: 0,
          growthCount: 0,
          outOfSetCount: 0,
        },
      ],
      health: { 'landing-campanas': null },
    });
    renderWithQueryClient(<MonitoringPanel />);
    await screen.findByText('landing-campanas');
    expect(screen.getByText('Vencida')).toBeInTheDocument();
    expect(screen.getByText('Sin datos recientes')).toBeInTheDocument();
    await screen.findByText(/todavía no tiene una propiedad de GA4 conectada/);
  });

  it('clickear un evento pide y muestra su serie de tendencia', async () => {
    const user = userEvent.setup();
    mockGet({
      overview: [
        {
          propertyAlias: 'tienda-online',
          linkState: 'active',
          collectorStale: false,
          dateHour: '2026091117',
          criticalCount: 0,
          attentionCount: 0,
          growthCount: 1,
          outOfSetCount: 0,
        },
      ],
      health: {
        'tienda-online': {
          propertyAlias: 'tienda-online',
          linkState: 'active',
          dateHour: '2026091117',
          collectorStale: false,
          events: [
            {
              eventName: 'purchase',
              count: 300,
              previousCount: 100,
              variationPct: 200,
              status: 'normal',
              anomalousRise: true,
              severity: 'growth',
              outOfSetByCapacity: false,
            },
          ],
        },
      },
      trend: [
        { dateHour: '2026091115', count: 90 },
        { dateHour: '2026091116', count: 95 },
        { dateHour: '2026091117', count: 300 },
      ],
    });
    renderWithQueryClient(<MonitoringPanel />);
    await screen.findByText('purchase');
    await user.click(screen.getByText('purchase'));
    await waitFor(() => expect(screen.getByText('Tendencia de purchase')).toBeInTheDocument());
    await waitFor(() =>
      expect(vi.mocked(api.get)).toHaveBeenCalledWith(
        expect.stringContaining('/properties/tienda-online/ga4/health/trend?eventName=purchase')
      )
    );
  });

  it('cambiar el rango temporal manda el "hours" correcto a la tendencia (bug real: el selector no afectaba ninguna consulta)', async () => {
    const user = userEvent.setup();
    mockGet({
      overview: [
        {
          propertyAlias: 'tienda-online',
          linkState: 'active',
          collectorStale: false,
          dateHour: '2026091117',
          criticalCount: 0,
          attentionCount: 0,
          growthCount: 1,
          outOfSetCount: 0,
        },
      ],
      health: {
        'tienda-online': {
          propertyAlias: 'tienda-online',
          linkState: 'active',
          dateHour: '2026091117',
          collectorStale: false,
          events: [
            {
              eventName: 'purchase',
              count: 300,
              previousCount: 100,
              variationPct: 200,
              status: 'normal',
              anomalousRise: true,
              severity: 'growth',
              outOfSetByCapacity: false,
            },
          ],
        },
      },
      trend: [{ dateHour: '2026091117', count: 300 }],
    });
    renderWithQueryClient(<MonitoringPanel />);

    await screen.findByText('purchase');
    await user.click(screen.getByRole('radio', { name: '7d' }));
    await user.click(screen.getByText('purchase'));

    await waitFor(() =>
      expect(vi.mocked(api.get)).toHaveBeenCalledWith(
        expect.stringContaining('/properties/tienda-online/ga4/health/trend?eventName=purchase&hours=168')
      )
    );
  });

  it('un evento fuera de set por capacidad muestra el candado', async () => {
    mockGet({
      overview: [
        {
          propertyAlias: 'tienda-online',
          linkState: 'active',
          collectorStale: false,
          dateHour: '2026091117',
          criticalCount: 0,
          attentionCount: 0,
          growthCount: 0,
          outOfSetCount: 1,
        },
      ],
      health: {
        'tienda-online': {
          propertyAlias: 'tienda-online',
          linkState: 'active',
          dateHour: '2026091117',
          collectorStale: false,
          events: [
            {
              eventName: 'evento_poco_frecuente',
              count: 0,
              previousCount: 0,
              variationPct: null,
              status: 'sin_datos',
              anomalousRise: false,
              severity: null,
              outOfSetByCapacity: true,
            },
          ],
        },
      },
    });
    renderWithQueryClient(<MonitoringPanel />);
    await screen.findByText('evento_poco_frecuente');
    expect(screen.getByText('Inactivo')).toBeInTheDocument();
    expect(screen.getByTitle(/No entró al muestreo/)).toBeInTheDocument();
  });
});
