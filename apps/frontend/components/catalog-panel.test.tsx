/**
 * Catálogo de eventos (REQUIREMENTS.md "⑤") — filtros, exportación y el
 * detalle por fila. Vista cross-propiedad con sus propios filtros de estado
 * local; next/navigation solo se usa para abrir el chat desde «Corregir».
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithQueryClient } from '../test-utils';
import { CatalogPanel } from './catalog-panel';
import { api } from '../lib/api-client';
import { setDemoMode } from '../lib/demo-mode';
import type { CatalogRow, GtmProperty } from '../lib/types';

vi.mock('../lib/api-client', () => ({ api: { get: vi.fn(), post: vi.fn(), put: vi.fn() } }));
const { routerPush } = vi.hoisted(() => ({ routerPush: vi.fn() }));
vi.mock('next/navigation', () => ({
  usePathname: () => '/catalog',
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ replace: vi.fn(), push: routerPush }),
}));


function property(alias: string): GtmProperty {
  return {
    alias,
    accountId: 'a',
    containerId: 'c',
    credentialsRef: 'r',
    activeWorkspaceId: 'ws',
    qaEnvironmentId: null,
    organizationId: null,
    containerPublicId: null,
    baseUrl: null,
    description: null,
    taggingStyles: ['sdk'],
  };
}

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
    parameters: [],
    status: 'active',
    containerVersionId: 'v5',
    publishedAt: new Date('2026-01-01').toISOString(),
    approvedBy: 'ana@ejemplo.com',
    qaEvidenceUrl: null,
    ...overrides,
  };
}

interface MockOverrides {
  properties?: GtmProperty[];
  rows?: CatalogRow[];
}

function setupApiMocks(overrides: MockOverrides = {}) {
  vi.mocked(api.get).mockImplementation(async (path: string) => {
    if (path === '/properties') return overrides.properties ?? [property('sitio-web'), property('landing-promo')];
    if (path.startsWith('/catalog')) return overrides.rows ?? [];
    return [];
  });
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('CatalogPanel', () => {
  it('sin eventos que coincidan, muestra el estado vacío', async () => {
    setupApiMocks({ rows: [] });
    renderWithQueryClient(<CatalogPanel />);
    await screen.findByText('No hay eventos que coincidan con estos filtros.');
  });

  it('lista los eventos en la tabla', async () => {
    setupApiMocks({ rows: [row()] });
    renderWithQueryClient(<CatalogPanel />);

    await screen.findByText('generate_lead');
    expect(screen.getByRole('columnheader', { name: 'Evento' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /generate_lead/ })).toBeInTheDocument(); // la fila entera es clickeable
  });

  it('filtrar por estado vuelve a pedir el catálogo con el filtro aplicado', async () => {
    setupApiMocks({ rows: [row()] });
    const user = userEvent.setup();
    renderWithQueryClient(<CatalogPanel />);

    await screen.findByText('generate_lead');
    await user.click(screen.getByRole('combobox', { name: 'Filtrar por estado' }));
    await user.click(await screen.findByRole('option', { name: 'Revertidos' }));

    await waitFor(() => expect(api.get).toHaveBeenCalledWith(expect.stringContaining('status=rolled_back')));
  });

  it('filtrar por "Incompleto" manda missingDescription en vez de status', async () => {
    setupApiMocks({ rows: [row()] });
    const user = userEvent.setup();
    renderWithQueryClient(<CatalogPanel />);

    await screen.findByText('generate_lead');
    await user.click(screen.getByRole('combobox', { name: 'Filtrar por estado' }));
    await user.click(await screen.findByRole('option', { name: 'Incompleto' }));

    await waitFor(() => expect(api.get).toHaveBeenCalledWith(expect.stringContaining('missingDescription=true')));
    expect(api.get).not.toHaveBeenCalledWith(expect.stringContaining('status='));
  });

  it('exportar dispara la mutation con el formato elegido y abre el archivo devuelto', async () => {
    setupApiMocks({ rows: [row()] });
    vi.mocked(api.post).mockResolvedValue({ fileUrl: 'https://ejemplo.com/export.csv' });
    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null);
    const user = userEvent.setup();
    renderWithQueryClient(<CatalogPanel />);

    await screen.findByText('generate_lead');
    await user.click(screen.getByRole('button', { name: 'Exportar' }));
    await user.click(await screen.findByRole('button', { name: '.csv' }));

    await waitFor(() =>
      expect(api.post).toHaveBeenCalledWith('/catalog/export', expect.objectContaining({ format: 'csv' }))
    );
    await waitFor(() => expect(openSpy).toHaveBeenCalledWith('https://ejemplo.com/export.csv', '_blank'));
  });

  describe('en Sandbox', () => {
    afterEach(() => setDemoMode(false));

    it('exportar arma el archivo en el navegador en vez de llamar al backend', async () => {
      setDemoMode(true);
      setupApiMocks({ rows: [row()] });
      const createObjectURLSpy = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:mock');
      const revokeObjectURLSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
      const user = userEvent.setup();
      renderWithQueryClient(<CatalogPanel />);

      await screen.findByText('generate_lead');
      await user.click(screen.getByRole('button', { name: 'Exportar' }));
      await user.click(await screen.findByRole('button', { name: '.csv' }));

      await waitFor(() => expect(createObjectURLSpy).toHaveBeenCalled());
      expect(api.post).not.toHaveBeenCalled();
      revokeObjectURLSpy.mockRestore();
    });
  });

  it('click en la fila abre el diálogo con la fila elegida (pedido explícito: toda la fila es clickeable, no hace falta un botón aparte)', async () => {
    setupApiMocks({ rows: [row()] });
    const user = userEvent.setup();
    renderWithQueryClient(<CatalogPanel />);

    await screen.findByText('generate_lead');
    await user.click(screen.getByText('generate_lead'));

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('generate_lead')).toBeInTheDocument();
    expect(dialog).toHaveTextContent('[Agent] GA4 - generate_lead');
  });

  it('la fila sigue abriendo el detalle con un clic, pero no es un control: con teclado se abre desde el nombre del evento', async () => {
    setupApiMocks({ rows: [row()] });
    const user = userEvent.setup();
    renderWithQueryClient(<CatalogPanel />);

    const open = await screen.findByRole('button', { name: 'Ver detalle de generate_lead' });
    const tableRow = open.closest('tr')!;
    expect(tableRow).not.toHaveAttribute('role');
    expect(tableRow).not.toHaveAttribute('tabindex');
    open.focus();
    await user.keyboard('{Enter}');
    expect(await screen.findByRole('dialog')).toHaveTextContent('generate_lead');
  });

  describe('Sincronizar (PLAN carpeta GTM Tracking Agent + Sincronizar)', () => {
    it('sin una propiedad elegida, el botón queda deshabilitado (cada carpeta es de un solo contenedor)', async () => {
      setupApiMocks({ rows: [] });
      renderWithQueryClient(<CatalogPanel />);

      const button = await screen.findByRole('button', { name: 'Sincronizar' });
      expect(button).toBeDisabled();
      expect(button).toHaveAttribute('title', 'Elige una propiedad para sincronizar');
    });

    it('con una propiedad elegida, sincroniza y muestra lo descubierto en un diálogo', async () => {
      setupApiMocks({ rows: [] });
      vi.mocked(api.post).mockResolvedValue({
        removedCount: 1,
        discovered: [{ entityType: 'tag', entityId: 'tag-manual', name: 'GA4 - manual_signup' }],
      });
      const user = userEvent.setup();
      renderWithQueryClient(<CatalogPanel />);

      await user.click(screen.getByRole('combobox', { name: 'Filtrar por propiedad' }));
      await user.click(await screen.findByRole('option', { name: 'sitio-web' }));

      await user.click(screen.getByRole('button', { name: 'Sincronizar' }));

      await waitFor(() => expect(api.post).toHaveBeenCalledWith('/properties/sitio-web/folder-sync', {}));
      const dialog = await screen.findByRole('dialog');
      expect(within(dialog).getByText('Se actualizaron 1 registro que ya no existía en GTM.')).toBeInTheDocument();
      expect(within(dialog).getByText('GA4 - manual_signup')).toBeInTheDocument();
    });

    it('"Agregar" adopta la fila y la marca como agregada, sin tocar las demás', async () => {
      setupApiMocks({ rows: [] });
      vi.mocked(api.post).mockImplementation(async (path: string) => {
        if (path === '/properties/sitio-web/folder-sync') {
          return {
            removedCount: 0,
            discovered: [
              { entityType: 'tag', entityId: 'tag-a', name: 'Tag A' },
              { entityType: 'trigger', entityId: 'trig-b', name: 'Trigger B' },
            ],
          };
        }
        if (path === '/properties/sitio-web/folder-sync/adopt') return { adopted: true };
        throw new Error(`ruta no mockeada: ${path}`);
      });
      const user = userEvent.setup();
      renderWithQueryClient(<CatalogPanel />);

      await user.click(screen.getByRole('combobox', { name: 'Filtrar por propiedad' }));
      await user.click(await screen.findByRole('option', { name: 'sitio-web' }));
      await user.click(screen.getByRole('button', { name: 'Sincronizar' }));

      const dialog = await screen.findByRole('dialog');
      const rowA = within(dialog).getByText('Tag A').closest('div')!.parentElement!;
      await user.click(within(rowA).getByRole('button', { name: 'Agregar' }));

      await waitFor(() =>
        expect(api.post).toHaveBeenCalledWith('/properties/sitio-web/folder-sync/adopt', {
          entityType: 'tag',
          entityId: 'tag-a',
        })
      );
      expect(await within(rowA).findByText('Agregada')).toBeInTheDocument();
      // La otra fila sigue con su propio botón, sin marcarse como agregada.
      expect(within(dialog).getByRole('button', { name: 'Agregar' })).toBeInTheDocument();
    });
  });

  describe('validación en vivo («Volver a validar» y «Corregir»)', () => {
    function health(overrides: Partial<NonNullable<CatalogRow['health']>> = {}): NonNullable<CatalogRow['health']> {
      return {
        status: 'fallido',
        possibleFalseAlarm: false,
        reason: 'El elemento ya no existe en la página o cambió.',
        lastAttemptOutcome: 'failed',
        lastOutcome: 'failed',
        lastValidatedAt: new Date(Date.now() - 3 * 24 * 3600_000).toISOString(),
        lastAttemptAt: new Date(Date.now() - 3 * 24 * 3600_000).toISOString(),
        lastCheckedVia: 'datalayer',
        frequencyHours: 24,
        frequencyOverride: null,
        ga4Status: null,
        queued: false,
        correctionStartedAt: null,
        ...overrides,
      };
    }

    function setupValidationMocks(options: { rows: CatalogRow[]; role?: string | null; failed?: number }) {
      vi.mocked(api.get).mockImplementation(async (path: string) => {
        if (path === '/properties') return [property('sitio-web'), property('landing-promo')];
        if (path === '/catalog/health-summary') return { failed: options.failed ?? 0, degraded: 0, pending: 0, failedEvents: [] };
        if (path.startsWith('/catalog')) return options.rows;
        if (path.endsWith('/my-role')) return { role: options.role === undefined ? 'editor' : options.role };
        return [];
      });
    }

    beforeEach(() => {
      sessionStorage.clear();
      routerPush.mockReset();
    });

    it('muestra el estado de una palabra y «Última validación: hace N días»', async () => {
      setupValidationMocks({ rows: [row({ health: health() })] });
      renderWithQueryClient(<CatalogPanel />);
      expect(await screen.findByText('Fallido')).toBeInTheDocument();
      expect(screen.getByText('Última validación: hace 3 días')).toBeInTheDocument();
    });

    it('filtrar por «Fallido» pide el catálogo por estado de salud', async () => {
      setupValidationMocks({ rows: [row({ health: health() })] });
      const user = userEvent.setup();
      renderWithQueryClient(<CatalogPanel />);
      await screen.findByText('generate_lead');
      await user.click(screen.getByRole('combobox', { name: 'Filtrar por estado' }));
      await user.click(await screen.findByRole('option', { name: 'Fallido' }));
      await waitFor(() => expect(api.get).toHaveBeenCalledWith(expect.stringContaining('health=fallido')));
    });

    it('«Volver a validar» de una fila encola su validación sin abrir el detalle', async () => {
      setupValidationMocks({ rows: [row({ health: health() })] });
      vi.mocked(api.post).mockResolvedValue({ queued: 1, alreadyQueued: 0, skipped: 0 });
      const user = userEvent.setup();
      renderWithQueryClient(<CatalogPanel />);
      await user.click(await screen.findByRole('button', { name: 'Volver a validar generate_lead' }));
      await waitFor(() =>
        expect(api.post).toHaveBeenCalledWith('/properties/sitio-web/catalog/validations', { ids: ['row-1'] })
      );
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });

    it('elegir varias filas y «Corregir» abre el chat con el contexto que arma el backend', async () => {
      setupValidationMocks({
        rows: [row({ health: health() }), row({ id: 'row-2', eventName: 'purchase', health: health({ status: 'degradado' }) })],
      });
      vi.mocked(api.post).mockResolvedValue({ propertyAlias: 'sitio-web', ids: ['row-1', 'row-2'], message: 'Necesito corregir 2 eventos.' });
      const user = userEvent.setup();
      renderWithQueryClient(<CatalogPanel />);
      // Las casillas aparecen recién al conocer el rol en cada propiedad.
      await screen.findAllByRole('checkbox', { name: 'Elegir generate_lead' });
      await user.click(screen.getByRole('checkbox', { name: 'Elegir todos los eventos' }));
      expect(screen.getByText('2 eventos elegidos')).toBeInTheDocument();
      const bar = screen.getByText('2 eventos elegidos').parentElement!;
      await user.click(within(bar).getByRole('button', { name: 'Corregir' }));

      await waitFor(() =>
        expect(api.post).toHaveBeenCalledWith('/properties/sitio-web/catalog/corrections', { ids: ['row-1', 'row-2'] })
      );
      await waitFor(() => expect(routerPush).toHaveBeenCalledWith('/?properties=sitio-web'));
      expect(JSON.parse(sessionStorage.getItem('chat-pending-handoff')!)).toMatchObject({
        text: 'Necesito corregir 2 eventos.',
        propertyAlias: 'sitio-web',
      });
    });

    it('no deja corregir juntas filas de propiedades distintas, y lo explica', async () => {
      setupValidationMocks({
        rows: [row({ health: health() }), row({ id: 'row-2', propertyAlias: 'landing-promo', health: health() })],
      });
      const user = userEvent.setup();
      renderWithQueryClient(<CatalogPanel />);
      // Las casillas aparecen recién al conocer el rol en cada propiedad.
      await screen.findAllByRole('checkbox', { name: 'Elegir generate_lead' });
      await user.click(screen.getByRole('checkbox', { name: 'Elegir todos los eventos' }));
      const bar = screen.getByText('2 eventos elegidos').parentElement!;
      expect(within(bar).getByRole('button', { name: 'Corregir' })).toBeDisabled();
      expect(within(bar).getByText('Elige eventos de una sola propiedad para corregirlos juntos.')).toBeInTheDocument();
    });

    it('un lector no ve acciones ni casillas', async () => {
      setupValidationMocks({ rows: [row({ health: health() })], role: 'viewer' });
      renderWithQueryClient(<CatalogPanel />);
      await screen.findByText('Fallido');
      expect(screen.queryByRole('button', { name: 'Volver a validar generate_lead' })).not.toBeInTheDocument();
      expect(screen.queryByRole('checkbox', { name: 'Elegir generate_lead' })).not.toBeInTheDocument();
    });

    it('avisa dentro de la app cuando hay eventos fallidos y ofrece verlos', async () => {
      setupValidationMocks({ rows: [row({ health: health() })], failed: 2 });
      const user = userEvent.setup();
      renderWithQueryClient(<CatalogPanel />);
      expect(await screen.findByText('2 eventos publicados fallaron en la última validación.')).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Ver fallidos' }));
      await waitFor(() => expect(api.get).toHaveBeenCalledWith(expect.stringContaining('health=fallido')));
    });
  });
});
