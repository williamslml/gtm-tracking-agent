import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), delete: vi.fn() }));
vi.mock('../lib/api-client', () => ({ api }));

import { GoogleConnectionPanel } from './google-connection-panel';

const snapshot = {
  syncedAt: '2026-12-05T10:00:00Z',
  gtm: [{ accountId: '10', name: 'Cuenta Norte', containers: [{ containerId: '1', publicId: 'GTM-AAA', name: 'Sitio principal' }] }],
  ga4: [{ accountId: '20', name: 'Cuenta Sur', properties: [{ propertyId: '30', name: 'Tienda' }] }],
};
const status = (connections: Record<string, string>, data: unknown = null) => ({ email: 'persona@example.com', connections, snapshot: data });
const answer = (value: unknown, properties: unknown[] = []) =>
  api.get.mockImplementation(async (url: string) => (url === '/properties' ? properties : value));

function renderPanel() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <GoogleConnectionPanel />
    </QueryClientProvider>
  );
}

let open: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  vi.resetAllMocks();
  open = vi.spyOn(window, 'open').mockReturnValue(null);
});
afterEach(() => open.mockRestore());

describe('GoogleConnectionPanel', () => {
  it('indica qué correo se usa y no permite sincronizar sin conexión', async () => {
    answer(status({ gtm: 'disconnected', ga4: 'disconnected' }));
    renderPanel();
    expect(await screen.findByText(/Se usa la cuenta de persona@example.com/)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Sincronizar' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: /^Desconectar/ })).not.toBeInTheDocument();
  });

  it('abre la autorización en el navegador al conectar', async () => {
    answer(status({ gtm: 'disconnected', ga4: 'disconnected' }));
    api.post.mockResolvedValue({ authorizationUrl: 'https://gtm-mcp.stape.io/authorize?x=1' });
    renderPanel();
    await userEvent.click(await screen.findByRole('button', { name: 'Conectar GTM' }));
    expect(api.post).toHaveBeenCalledWith('/google/connect', { server: 'gtm' });
    expect(open).toHaveBeenCalledWith('https://gtm-mcp.stape.io/authorize?x=1', '_blank', 'noopener');
  });

  it('sincroniza y muestra el motivo si un servicio falla', async () => {
    answer(status({ gtm: 'connected', ga4: 'connected' }, snapshot));
    api.post.mockResolvedValue({ snapshot, failed: [{ server: 'ga4', message: 'Se alcanzó el límite de consultas.' }] });
    renderPanel();
    await userEvent.click(await screen.findByRole('button', { name: 'Sincronizar' }));
    expect(api.post).toHaveBeenCalledWith('/google/sync');
    expect(await screen.findByRole('alert')).toHaveTextContent('GA4: Se alcanzó el límite de consultas.');
  });

  it('busca por nombre de contenedor o identificador', async () => {
    answer(status({ gtm: 'connected', ga4: 'connected' }, snapshot));
    renderPanel();
    await userEvent.type(await screen.findByRole('textbox'), 'gtm-aaa');
    expect(screen.getByText('Sitio principal')).toBeVisible();
    expect(screen.queryByText('Tienda')).not.toBeInTheDocument();
    expect(screen.getByText('No hay resultados en GA4.')).toBeVisible();
  });

  it('muestra por qué se rechazó la cuenta y ofrece copiar el enlace para elegir otra', async () => {
    answer({
      ...status({ gtm: 'disconnected', ga4: 'connected' }),
      errors: { gtm: 'Autorizaste con otra@example.com. Solo se admite persona@example.com.' },
    });
    api.post.mockResolvedValue({ authorizationUrl: 'https://gtm-mcp.stape.io/authorize?x=1' });
    const user = userEvent.setup();
    const copy = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue(undefined);
    renderPanel();
    expect(await screen.findByRole('alert')).toHaveTextContent('Autorizaste con otra@example.com');
    await user.click(screen.getByRole('button', { name: 'Conectar GTM' }));
    await user.click(await screen.findByRole('button', { name: 'Copiar enlace' }));
    expect(copy).toHaveBeenCalledWith('https://gtm-mcp.stape.io/authorize?x=1');
  });

  it('en modo de pruebas lo avisa y muestra con qué cuenta quedó cada conexión', async () => {
    answer({
      ...status({ gtm: 'connected', ga4: 'connected' }),
      anyAccount: true,
      accounts: { gtm: 'cliente@example.com', ga4: 'otra@example.com' },
    });
    renderPanel();
    expect(await screen.findByText(/Modo de pruebas: puedes autorizar con cualquier cuenta/)).toBeVisible();
    expect(screen.getByText('Cuenta: cliente@example.com')).toBeVisible();
    expect(screen.getByText('Cuenta: otra@example.com')).toBeVisible();
  });

  it('agrega un contenedor con nombre y dirección del sitio', async () => {
    answer(status({ gtm: 'connected', ga4: 'connected' }, snapshot));
    api.post.mockResolvedValue({ alias: 'Sitio principal' });
    renderPanel();
    await userEvent.click(await screen.findByRole('button', { name: 'Agregar Sitio principal' }));
    expect(screen.getByText(/Si tiene el rol constructor y usa el SDK de .*, se instala y se publica solo/)).toBeVisible();
    await userEvent.type(screen.getByLabelText('Dirección del sitio'), 'ejemplo.com');
    await userEvent.click(screen.getByRole('button', { name: 'Agregar contenedor' }));
    expect(api.post).toHaveBeenCalledWith('/gtm-onboarding/setup', {
      alias: 'Sitio principal',
      accountId: '10',
      containerId: '1',
      baseUrl: 'https://ejemplo.com/',
    });
    // Paso siguiente: elegir qué hace el contenedor (nada se instala sin confirmarlo).
    expect(await screen.findByText('¿Qué hace esta propiedad?')).toBeVisible();
  });

  it('muestra los contenedores que ya están en GTM Tracking Agent y permite quitarlos', async () => {
    answer(status({ gtm: 'connected', ga4: 'connected' }, snapshot), [{ alias: 'Tienda web', accountId: '10', containerId: '1' }]);
    api.post.mockResolvedValue({});
    renderPanel();
    expect(await screen.findByText('En GTM Tracking Agent: Tienda web')).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Quitar Tienda web' }));
    await userEvent.click(screen.getByRole('button', { name: 'Quitar' }));
    expect(api.post).toHaveBeenCalledWith('/properties/Tienda%20web/disconnect');
  });

  it('desconecta solo el servicio elegido', async () => {
    answer(status({ gtm: 'connected', ga4: 'connected' }));
    api.delete.mockResolvedValue(undefined);
    renderPanel();
    await userEvent.click(await screen.findByRole('button', { name: 'Desconectar GA4' }));
    expect(screen.getByText(/La otra conexión no cambia/)).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Desconectar' }));
    expect(api.delete).toHaveBeenCalledWith('/google/connection?server=ga4');
  });

  it('pide reconectar cuando la autorización venció', async () => {
    answer(status({ gtm: 'reconnect', ga4: 'connected' }, snapshot));
    renderPanel();
    expect(await screen.findByRole('button', { name: 'Reconectar GTM' })).toBeVisible();
  });
});
