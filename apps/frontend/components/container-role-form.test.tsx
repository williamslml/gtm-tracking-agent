/**
 * «¿Qué hace esta propiedad?» (container-role-form.tsx): aviso sin rol
 * confirmado, prellenado con la detección (sin guardar), roles no
 * exclusivos, alcance por subdominio o rutas, lo detectado y no gestionado
 * como información, y conflictos devueltos por el servidor.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithQueryClient } from '../test-utils';
import { ContainerRoleForm, ROLE_NOT_CONFIRMED_BANNER } from './container-role-form';
import { ContainerRoleSection } from './container-role-section';
import { api } from '../lib/api-client';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() } }));
vi.mock('../lib/api-client', () => ({ api: { get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn() } }));

const unconfirmed = {
  propertyAlias: 'tracking',
  roles: [],
  confirmed: false,
  confirmedAt: null,
  confirmedBy: null,
  scope: { type: 'domain', host: 'sitio.com', routes: [] },
  receivesFrom: [],
};
const builder = { ...unconfirmed, propertyAlias: 'constructor', roles: ['builder'], confirmed: true };

const detection = {
  pages: [],
  warnings: ['En / también carga GTM-OTRO, que GTM Tracking Agent no gestiona. Si también envía a G-1, el mismo evento puede contarse dos veces.'],
  containers: [
    {
      containerPublicId: 'GTM-TRACK',
      managed: true,
      propertyAlias: 'tracking',
      suggestedRoles: ['tracking'],
      reasons: ['2 tag(s) de plataformas (gaawe, awct).'],
      scope: { type: 'routes', host: 'sitio.com', routes: ['/checkout'] },
      loadsOn: ['/checkout'],
      receivesFrom: ['constructor'],
      currentRoles: [],
      currentRoleConfirmed: false,
    },
    {
      containerPublicId: 'GTM-OTRO',
      managed: false,
      propertyAlias: null,
      suggestedRoles: [],
      reasons: ['Detectado en el sitio, no gestionado por GTM Tracking Agent.'],
      scope: { type: 'domain', host: 'sitio.com', routes: [] },
      loadsOn: ['/'],
      receivesFrom: [],
      currentRoles: [],
      currentRoleConfirmed: false,
    },
  ],
  platforms: [
    { platform: 'ga4', platformId: 'G-1', loadsOn: ['/'], scope: { type: 'domain', host: 'sitio.com', routes: [] }, managedBy: [] },
  ],
};

beforeEach(() => {
  vi.mocked(api.get).mockReset().mockImplementation(async (path: string) => {
    if (path === '/properties/tracking/container-role') return unconfirmed;
    if (path === '/organizations/active/container-roles') return { roles: [builder, unconfirmed], conflicts: [] };
    return null;
  });
  vi.mocked(api.post).mockReset();
  vi.mocked(api.put).mockReset();
});

describe('ContainerRoleForm', () => {
  it('sin rol confirmado muestra el aviso para instalar el SDK', async () => {
    renderWithQueryClient(<ContainerRoleForm alias="tracking" />);
    expect(await screen.findByText(ROLE_NOT_CONFIRMED_BANNER)).toBeInTheDocument();
  });

  it('si no se puede cargar el rol, lo dice y ofrece reintentar', async () => {
    vi.mocked(api.get).mockRejectedValue(new Error('fallo'));
    renderWithQueryClient(<ContainerRoleForm alias="tracking" />);
    expect(await screen.findByText('No se pudieron cargar los roles de la propiedad.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Reintentar' })).toBeInTheDocument();
  });

  it('la detección prellena roles, rutas y relaciones; lo no gestionado queda solo como información', async () => {
    vi.mocked(api.post).mockResolvedValue(detection);
    renderWithQueryClient(<ContainerRoleForm alias="tracking" autoDetect />);

    await waitFor(() => expect(api.post).toHaveBeenCalledWith('/properties/tracking/container-detection', {}));
    expect(await screen.findByRole('button', { name: 'Distribuidor' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'Constructor' })).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByLabelText('Rutas (una por línea)')).toHaveValue('/checkout');
    expect(screen.getByRole('checkbox', { name: 'constructor' })).toBeChecked();
    const otro = screen.getAllByRole('listitem').find((item) => item.textContent?.startsWith('GTM-OTRO'));
    expect(otro).toHaveTextContent('No gestionado');
    // Nunca se pide conectar ni dar acceso a lo que no gestiona GTM Tracking Agent.
    expect(screen.queryByRole('button', { name: /GTM-OTRO/ })).not.toBeInTheDocument();
    expect(screen.getByText(/contarse dos veces/)).toBeInTheDocument();
    expect(api.put).not.toHaveBeenCalled();
  });

  it('un destino detectado se gestiona solo con un clic, con su alcance sugerido', async () => {
    vi.mocked(api.post).mockImplementation(async (path: string) =>
      path.endsWith('/container-detection') ? detection : { warnings: [] }
    );
    renderWithQueryClient(<ContainerRoleForm alias="tracking" autoDetect />);

    await userEvent.click(await screen.findByRole('button', { name: 'Agregar G-1 a GTM Tracking Agent' }));

    await waitFor(() =>
      expect(api.post).toHaveBeenCalledWith('/properties/tracking/platform-consents', {
        platform: 'ga4',
        platformId: 'G-1',
        scope: { type: 'domain', host: 'sitio.com', routes: [] },
      })
    );
  });

  it('marca los dos roles, recibe de sí misma y guarda un subdominio', async () => {
    vi.mocked(api.put).mockResolvedValue({ ...unconfirmed, roles: ['builder', 'tracking'], confirmed: true });
    const onSaved = vi.fn();
    renderWithQueryClient(<ContainerRoleForm alias="tracking" onSaved={onSaved} />);

    await userEvent.click(await screen.findByRole('button', { name: 'Constructor' }));
    await userEvent.click(screen.getByRole('button', { name: 'Distribuidor' }));
    await userEvent.click(screen.getByRole('button', { name: 'Subdominio' }));
    await userEvent.clear(screen.getByLabelText('Subdominio'));
    await userEvent.type(screen.getByLabelText('Subdominio'), '*.sitio.com');
    await userEvent.click(screen.getByRole('checkbox', { name: 'Esta misma propiedad' }));
    await userEvent.click(screen.getByRole('button', { name: 'Guardar roles' }));

    await waitFor(() =>
      expect(api.put).toHaveBeenCalledWith('/properties/tracking/container-role', {
        roles: ['builder', 'tracking'],
        scope: { type: 'subdomain', host: '*.sitio.com', routes: [] },
        receivesFrom: ['tracking'],
      })
    );
    expect(onSaved).toHaveBeenCalled();
  });

  it('confirma tracking con alcance por rutas y un constructor de origen', async () => {
    vi.mocked(api.put).mockResolvedValue({ ...unconfirmed, roles: ['tracking'], confirmed: true });
    renderWithQueryClient(<ContainerRoleForm alias="tracking" />);

    await userEvent.click(await screen.findByRole('button', { name: 'Distribuidor' }));
    await userEvent.click(screen.getByRole('button', { name: 'Rutas' }));
    await userEvent.type(screen.getByLabelText('Rutas (una por línea)'), '/checkout{enter}/cuenta/*');
    await userEvent.click(await screen.findByRole('checkbox', { name: 'constructor' }));
    await userEvent.click(screen.getByRole('button', { name: 'Guardar roles' }));

    await waitFor(() =>
      expect(api.put).toHaveBeenCalledWith('/properties/tracking/container-role', {
        roles: ['tracking'],
        scope: { type: 'routes', host: 'sitio.com', routes: ['/checkout', '/cuenta/*'] },
        receivesFrom: ['constructor'],
      })
    );
  });

  it('sin roles marcados se confirma como no gestionado', async () => {
    vi.mocked(api.put).mockResolvedValue({ ...unconfirmed, confirmed: true });
    renderWithQueryClient(<ContainerRoleForm alias="tracking" />);

    expect(await screen.findByText(/GTM Tracking Agent no gestiona esta propiedad/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Guardar roles' }));

    await waitFor(() =>
      expect(api.put).toHaveBeenCalledWith('/properties/tracking/container-role', expect.objectContaining({ roles: [], receivesFrom: [] }))
    );
  });

  it('en el alta pregunta la forma de etiquetar, prellenada con la sugerencia, y la manda con los roles', async () => {
    vi.mocked(api.get).mockImplementation(async (path: string) => {
      if (path === '/properties/tracking/container-role') return unconfirmed;
      if (path === '/organizations/active/container-roles') return { roles: [builder, unconfirmed], conflicts: [] };
      if (path === '/properties/tracking/tagging-styles/suggestion') {
        return { sdkInstalled: false, sdkEventCount: 0, nativeEventCount: 4, nativeExamples: [], suggestedStyles: ['native'], allowedStyles: ['sdk'], liveVersionRead: true };
      }
      return null;
    });
    vi.mocked(api.put).mockResolvedValue({ ...unconfirmed, roles: ['builder'], confirmed: true });
    renderWithQueryClient(<ContainerRoleForm alias="tracking" askTaggingStyles />);

    await userEvent.click(await screen.findByRole('button', { name: 'Constructor' }));
    const native = await screen.findByRole('checkbox', { name: 'Nativo de GTM' });
    await waitFor(() => expect(native).toBeChecked());
    expect(screen.getByText('Con el estilo Nativo de GTM no se instala el SDK.')).toBeInTheDocument();

    // Al menos una forma: sin ninguna no se puede confirmar.
    await userEvent.click(native);
    expect(screen.getAllByText('Elige al menos un estilo de etiquetado.').length).toBeGreaterThan(0);
    expect(screen.getByRole('button', { name: 'Guardar roles' })).toBeDisabled();

    await userEvent.click(native);
    await userEvent.click(screen.getByRole('button', { name: 'Guardar roles' }));
    await waitFor(() =>
      expect(api.put).toHaveBeenCalledWith(
        '/properties/tracking/container-role',
        expect.objectContaining({ roles: ['builder'], taggingStyles: ['native'] })
      )
    );
  });

  it('muestra el conflicto que devuelve el servidor', async () => {
    vi.mocked(api.put).mockRejectedValue(new Error('a y b son constructores de todo sitio.com.'));
    renderWithQueryClient(<ContainerRoleForm alias="tracking" />);

    await userEvent.click(await screen.findByRole('button', { name: 'Constructor' }));
    await userEvent.click(screen.getByRole('button', { name: 'Guardar roles' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('constructores de todo sitio.com');
  });
});

describe('ContainerRoleSection', () => {
  it('resume roles, alcance y de quién recibe eventos', async () => {
    vi.mocked(api.get).mockImplementation(async (path: string) =>
      path === '/properties/tracking/container-role'
        ? {
            ...unconfirmed,
            roles: ['builder', 'tracking'],
            confirmed: true,
            scope: { type: 'routes', host: 'sitio.com', routes: ['/checkout'] },
            receivesFrom: ['constructor', 'tracking'],
          }
        : { roles: [], conflicts: [] }
    );
    renderWithQueryClient(<ContainerRoleSection alias="tracking" />);

    expect(await screen.findByText('Constructor y Distribuidor')).toBeInTheDocument();
    expect(screen.getByText('Rutas: /checkout en sitio.com')).toBeInTheDocument();
    expect(screen.getByText('constructor, esta misma propiedad')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Editar roles' })).toBeInTheDocument();
  });
});
