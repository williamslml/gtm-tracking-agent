/**
 * Popup de Plataformas (2026-09-17): lista compacta (nombre + lápiz, alias e
 * ID debajo), edición en una segunda vista del mismo dialog y alta de
 * conexiones.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithQueryClient } from '../test-utils';
import { Dialog, DialogContent } from './ui/dialog';
import { PartnersPanel } from './partners-panel';

/** El panel vive siempre dentro de un `DialogContent` (es una vista del popup
 *  de la propiedad), así que el test replica ese contexto — necesario además
 *  porque el header usa `DialogTitle` de Radix, que exige un `Dialog.Root`. */
function renderPanel(onBack = vi.fn()) {
  return renderWithQueryClient(
    <Dialog open>
      <DialogContent>
        <PartnersPanel propertyAlias="sitio-web" onBack={onBack} />
      </DialogContent>
    </Dialog>
  );
}

const CONSENTS = [
  { id: 'c1', platform: 'ga4', platformId: 'G-1', alias: 'GA4 - Tienda', revokedAt: null },
  { id: 'c2', platform: 'meta', platformId: 'pixel-1', alias: null, revokedAt: null },
];

const STATUSES = [
  { platform: 'ga4', state: 'installed', connection: { id: 'c1', alias: 'GA4 - Tienda' } },
  { platform: 'meta', state: 'installed-not-published', connection: { id: 'c2', alias: null } },
];

/** El cliente HTTP real lee `response.text()`, así que el mock lo expone. */
function jsonResponse(body: unknown) {
  return { ok: true, status: 200, text: async () => JSON.stringify(body) };
}

function mockFetch(consents = CONSENTS) {
  return vi.fn(async (url: string, init?: RequestInit) => {
    if (String(url).includes('platform-consents') && (!init || init.method === undefined || init.method === 'GET')) {
      return jsonResponse({ consents });
    }
    if (String(url).includes('platform-status')) {
      return jsonResponse({ platforms: STATUSES });
    }
    return jsonResponse({});
  });
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('PartnersPanel', () => {
  it('lista las conexiones en tabla, con plataforma, alias, ID y el punto de estado', async () => {
    vi.stubGlobal('fetch', mockFetch());

    renderPanel();

    // Encabezados de la tabla (la última columna no lleva título).
    expect(await screen.findByRole('columnheader', { name: 'Plataforma' })).toBeTruthy();
    expect(screen.getByRole('columnheader', { name: 'Alias' })).toBeTruthy();
    expect(screen.getByRole('columnheader', { name: 'ID' })).toBeTruthy();

    // Cada dato en su propia celda: plataforma, alias e ID por separado.
    expect(screen.getByText('GA4')).toBeTruthy();
    expect(screen.getByText('GA4 - Tienda')).toBeTruthy();
    expect(screen.getByText('G-1')).toBeTruthy();
    expect(screen.getByText('Meta')).toBeTruthy();
    // Sin alias, la celda queda con el guion de "sin dato" (nunca "Sin alias").
    expect(screen.getByText('pixel-1')).toBeTruthy();
    expect(screen.queryByText('Sin alias')).toBeNull();
  });

  it('abre la vista de edición y guarda alias, ID y plataforma (PATCH)', async () => {
    const fetchMock = mockFetch();
    vi.stubGlobal('fetch', fetchMock);

    renderPanel();
    await userEvent.click(await screen.findByRole('button', { name: 'Editar GA4' }));

    const aliasInput = screen.getByLabelText('Alias');
    await userEvent.clear(aliasInput);
    await userEvent.type(aliasInput, 'GA4 - Blog');
    await userEvent.click(screen.getByRole('button', { name: 'Guardar' }));

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/backend/properties/sitio-web/platform-consents/c1',
        expect.objectContaining({
          method: 'PATCH',
          body: JSON.stringify({ platform: 'ga4', platformId: 'G-1', alias: 'GA4 - Blog', scope: null }),
        })
      )
    );
  });

  it('elimina la conexión desde la vista de edición (DELETE)', async () => {
    const fetchMock = mockFetch();
    vi.stubGlobal('fetch', fetchMock);

    renderPanel();
    await userEvent.click(await screen.findByRole('button', { name: 'Editar GA4' }));
    await userEvent.click(screen.getByRole('button', { name: /Eliminar plataforma/ }));
    await userEvent.click(await screen.findByRole('button', { name: 'Eliminar' }));

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/backend/properties/sitio-web/platform-consents/c1',
        expect.objectContaining({ method: 'DELETE' })
      )
    );
  });

  it('muestra el empty state con el botón para agregar la primera conexión', async () => {
    vi.stubGlobal('fetch', mockFetch([]));

    renderPanel();

    expect(await screen.findByText(/Todavía no agregaste ninguna plataforma/)).toBeTruthy();
    expect(screen.getByRole('button', { name: /Agregar plataforma/ })).toBeTruthy();
  });

  it('agrega una conexión nueva con plataforma, ID y alias (POST)', async () => {
    const fetchMock = mockFetch([]);
    vi.stubGlobal('fetch', fetchMock);

    renderPanel();
    await userEvent.click(await screen.findByRole('button', { name: /Agregar plataforma/ }));

    await userEvent.selectOptions(screen.getByLabelText('Plataforma'), 'ga4');
    await userEvent.type(screen.getByLabelText('Measurement ID'), 'G-EJEMPLO');
    // El alias tiene tope de 10 caracteres (el input lo corta al tipear).
    await userEvent.type(screen.getByLabelText('Alias'), 'GA4 - Prod');
    await userEvent.click(screen.getByRole('button', { name: 'Agregar' }));

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/backend/properties/sitio-web/platform-consents',
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({ platform: 'ga4', platformId: 'G-EJEMPLO', alias: 'GA4 - Prod', scope: null }),
        })
      )
    );
  });

  it('una conexión puede limitarse a algunas rutas (varios destinos de la misma plataforma)', async () => {
    const fetchMock = mockFetch([]);
    vi.stubGlobal('fetch', fetchMock);

    renderPanel();
    await userEvent.click(await screen.findByRole('button', { name: /Agregar plataforma/ }));
    await userEvent.selectOptions(screen.getByLabelText('Plataforma'), 'ga4');
    await userEvent.type(screen.getByLabelText('Measurement ID'), 'G-PAGO');
    await userEvent.selectOptions(screen.getByLabelText('Dónde aplica'), 'routes');
    await userEvent.type(screen.getByLabelText('Dominio'), 'sitio.com');
    await userEvent.type(screen.getByLabelText('Rutas (una por línea)'), '/checkout');
    await userEvent.click(screen.getByRole('button', { name: 'Agregar' }));

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/backend/properties/sitio-web/platform-consents',
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({
            platform: 'ga4',
            platformId: 'G-PAGO',
            alias: null,
            scope: { type: 'routes', host: 'sitio.com', routes: ['/checkout'] },
          }),
        })
      )
    );
  });

  it('el alias se corta a 10 caracteres', async () => {
    vi.stubGlobal('fetch', mockFetch([]));

    renderPanel();
    await userEvent.click(await screen.findByRole('button', { name: /Agregar plataforma/ }));

    const aliasInput = screen.getByLabelText('Alias');
    await userEvent.type(aliasInput, 'Un alias larguisimo');

    expect(aliasInput).toHaveValue('Un alias l');
  });

  it('el botón Volver regresa al detalle de la propiedad', async () => {
    vi.stubGlobal('fetch', mockFetch());
    const onBack = vi.fn();

    renderPanel(onBack);
    await userEvent.click(await screen.findByRole('button', { name: /Volver/ }));

    expect(onBack).toHaveBeenCalled();
  });
});


