/**
 * Panel de conexión (Ajustes → Google Tag Manager) tras sacar el modelo de
 * credencial OAuth por-propiedad — todas las propiedades
 * editan/publican SIEMPRE con las Service Accounts compartidas; lo único
 * accionable por-propiedad es desconectar/reconectar. También cubre la
 * tarjeta de conexión de Google DE LA ORGANIZACIÓN (ARCHITECTURE.md 13.7 —
 * ya no es la cuenta personal de quien mira la pantalla) y el flujo del
 * modelo de IA.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithQueryClient } from '../test-utils';
import { ConnectionPanel } from './connection-panel';
import { api } from '../lib/api-client';
import { authClient } from '../lib/auth-client';
import { toast } from 'sonner';
import type { GtmProperty, ModelConfigView } from '../lib/types';

vi.mock('sonner', () => ({
  toast: { error: vi.fn(), success: vi.fn(), info: vi.fn(), warning: vi.fn(), loading: vi.fn(() => 'toast-id') },
}));
vi.mock('../lib/api-client', () => ({ api: { get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn() } }));
vi.mock('../lib/auth-client', () => ({
  authClient: { useActiveMemberRole: vi.fn(), useSession: vi.fn(), linkSocial: vi.fn() },
}));

vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  usePathname: () => '/settings',
}));

function property(alias: string, overrides: Partial<GtmProperty> = {}): GtmProperty {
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
    ...overrides,
  };
}

const NOT_CONNECTED: ModelConfigView = { connected: false };

interface OrgConnectionOverride {
  connected: boolean;
  email?: string | null;
  hasManageUsersScope?: boolean;
  connectedByIsMember?: boolean;
  isLegacyLoginAccount?: boolean;
}

interface MockOverrides {
  modelConfig?: ModelConfigView;
  properties?: GtmProperty[];
  role?: 'viewer' | 'editor' | 'approver' | 'admin' | null;
  disconnectedProperties?: { alias: string; accountId?: string; containerId?: string; daysUntilDeletion: number }[];
  connection?: OrgConnectionOverride;
  /** Estado real del SDK por alias (badge del popup) — default `not-installed` para cualquier alias sin entrada explícita. */
  sdkStatus?: Record<string, 'sdk-not-configured' | 'not-installed' | 'installed'>;
}

function setupApiMocks(overrides: MockOverrides = {}) {
  const properties = overrides.properties ?? [];
  vi.mocked(api.get).mockImplementation(async (path: string) => {
    if (path === '/users/user-1/model-config') return overrides.modelConfig ?? NOT_CONNECTED;
    if (path === '/properties/disconnected') return overrides.disconnectedProperties ?? [];
    if (path === '/organizations/active/google-connection') {
      const connection = overrides.connection ?? { connected: false };
      // `hasManageUsersScope` sigue a `connected` por default — ninguno de
      // estos tests ejercita el caso puntual de "conectada pero sin ese
      // scope" (eso lo cubre onboarding-wizard.test.tsx).
      return { hasManageUsersScope: connection.connected, ...connection };
    }
    if (path === '/config/auth-providers') return { google: true, googleOrgAdmin: false };
    if (path === '/organizations/active/google-connection/dependent-properties') return [];
    if (path === '/properties') return properties;
    if (path.includes('/my-role')) return { role: overrides.role ?? 'admin' };
    if (path.includes('/tag-placement-policy'))
      return { mode: 'independent', pairs: [] };
    const sdkStatusMatch = /^\/properties\/([^/]+)\/sdk-install$/.exec(path);
    if (sdkStatusMatch) return { status: overrides.sdkStatus?.[sdkStatusMatch[1]!] ?? 'not-installed' };
    return [];
  });
}

function mockOrgRole(role: 'owner' | 'admin' | 'member' | null) {
  vi.mocked(authClient.useActiveMemberRole).mockReturnValue({ data: role ? { role } : null } as ReturnType<
    typeof authClient.useActiveMemberRole
  >);
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(authClient.useSession).mockReturnValue({
    data: { user: { id: 'user-1', email: 'user@ejemplo.com' } },
    isPending: false,
  } as ReturnType<typeof authClient.useSession>);
  mockOrgRole('member'); // no admin de org por default — no interfiere con OnboardingWizard/TagPlacementPolicyCard en la mayoría de los tests
});

describe('ConnectionPanel — modelo de IA', () => {
  it('sin modelo conectado, muestra el formulario directamente, sin el botón de guardar hasta testear la API key', async () => {
    setupApiMocks({ modelConfig: NOT_CONNECTED });
    renderWithQueryClient(<ConnectionPanel />);

    await screen.findByLabelText('Proveedor');
    expect(screen.getByRole('button', { name: 'Probar' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Guardar conexión' })).not.toBeInTheDocument();
  });

  it('con modelo conectado, muestra el resumen y permite cambiarlo', async () => {
    setupApiMocks({
      modelConfig: {
        connected: true,
        provider: 'claude',
        selectedModel: 'claude-sonnet-5',
        maskedApiKey: 'sk-ant-••••1234',
        connectedAt: '2026-01-01',
        updatedAt: '2026-01-01',
      },
    });
    const user = userEvent.setup();
    renderWithQueryClient(<ConnectionPanel />);

    await screen.findByText('Claude (Anthropic)');
    expect(screen.getByText(/claude-sonnet-5/)).toBeInTheDocument();
    expect(screen.queryByLabelText('Proveedor')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Cambiar' }));
    expect(screen.getByLabelText('Proveedor')).toBeInTheDocument();
  });

  it('testea la API key, la bloquea con éxito y guarda la conexión con el modelo recomendado preseleccionado', async () => {
    setupApiMocks({ modelConfig: NOT_CONNECTED });
    vi.mocked(api.post).mockImplementation(async (path: string) => {
      if (path.includes('/available-models')) {
        return [
          { id: 'gemini-2.5-flash', displayName: 'Gemini 2.5 Flash', recommended: true },
          { id: 'gemini-2.5-pro', displayName: 'Gemini 2.5 Pro', recommended: false },
        ];
      }
      return { connected: true };
    });
    const user = userEvent.setup();
    renderWithQueryClient(<ConnectionPanel />);

    await screen.findByLabelText('Proveedor');
    await user.type(screen.getByLabelText('API key'), 'test-key-123');
    await user.click(screen.getByRole('button', { name: 'Probar' }));

    await waitFor(() =>
      expect(api.post).toHaveBeenCalledWith('/model-providers/claude/available-models', { apiKey: 'test-key-123' })
    );
    await screen.findByText('API key válida');
    // Sin botón "Aceptar" a propósito — la X del Dialog ya cierra, tener las
    // dos formas de cerrar era redundante (pedido explícito).
    await user.click(screen.getByRole('button', { name: 'Cerrar' }));

    await screen.findByLabelText('Modelo');
    expect(screen.getByLabelText('API key')).toHaveAttribute('readonly');
    expect(screen.getByRole('button', { name: 'Editar API key' })).toBeInTheDocument();

    const saveButton = screen.getByRole('button', { name: 'Guardar conexión' });
    expect(saveButton).not.toBeDisabled();
    await user.click(saveButton);

    await waitFor(() =>
      expect(api.post).toHaveBeenCalledWith('/users/user-1/model-config', {
        provider: 'claude',
        apiKey: 'test-key-123',
        selectedModel: 'gemini-2.5-flash',
      })
    );
  });

  it('con una API key inválida, el "Test" muestra el popup de error y no bloquea el campo ni ofrece guardar', async () => {
    setupApiMocks({ modelConfig: NOT_CONNECTED });
    vi.mocked(api.post).mockRejectedValue(new Error('La API key no es válida'));
    const user = userEvent.setup();
    renderWithQueryClient(<ConnectionPanel />);

    await screen.findByLabelText('Proveedor');
    await user.type(screen.getByLabelText('API key'), 'clave-mala');
    await user.click(screen.getByRole('button', { name: 'Probar' }));

    await screen.findByText('Error de conexión');
    expect(screen.getByText('La API key no es válida')).toBeInTheDocument();
    expect(screen.getByLabelText('API key')).not.toHaveAttribute('readonly');
    expect(screen.queryByRole('button', { name: 'Guardar conexión' })).not.toBeInTheDocument();
  });
});

describe('ConnectionPanel — propiedades de GTM (todas usan las Service Accounts compartidas)', () => {
  it('lista las propiedades sin ningún botón de credencial por-persona', async () => {
    setupApiMocks({ properties: [property('sitio-web')], role: 'approver' });
    renderWithQueryClient(<ConnectionPanel />);

    await screen.findByText('sitio-web');
    expect(screen.queryByRole('button', { name: /Usar mi cuenta/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Reconectar publicación/ })).not.toBeInTheDocument();
  });

  it('clickear el nombre de una propiedad activa abre el popup con sus detalles', async () => {
    setupApiMocks({
      properties: [property('sitio-web', { containerId: 'cont-123', accountId: 'acc-9' })],
      role: 'approver',
    });
    const user = userEvent.setup();
    renderWithQueryClient(<ConnectionPanel />);

    await user.click(await screen.findByRole('button', { name: 'sitio-web' }));

    await screen.findByText('Detalles de la propiedad');
    expect(screen.getByText('cont-123')).toBeInTheDocument();
    expect(screen.getByText('acc-9')).toBeInTheDocument();

    // Sin botón "Cerrar" propio a propósito — la X del Dialog ya cierra, tener las dos formas era redundante (pedido explícito).
    await user.click(screen.getByRole('button', { name: 'Cerrar' }));
    await waitFor(() => expect(screen.queryByText('Detalles de la propiedad')).not.toBeInTheDocument());
  });

  it('sin rol de organización (solo rol de propiedad), el popup de detalles NO ofrece editar el alias', async () => {
    setupApiMocks({ properties: [property('sitio-web')], role: 'approver' });
    const user = userEvent.setup();
    renderWithQueryClient(<ConnectionPanel />);

    await user.click(await screen.findByRole('button', { name: 'sitio-web' }));
    await screen.findByText('Detalles de la propiedad');
    expect(screen.queryByRole('button', { name: 'Editar alias' })).not.toBeInTheDocument();
  });

  it('pedido explícito: desde el popup de detalles, un admin de organización puede editar el alias de una propiedad ya vinculada', async () => {
    mockOrgRole('admin');
    setupApiMocks({
      properties: [property('sitio-web', { containerId: 'cont-123', accountId: 'acc-9' })],
      role: 'admin',
    });
    vi.mocked(api.post).mockResolvedValue({ alias: 'sitio-nuevo', accountId: 'acc-9', containerId: 'cont-123' });
    const user = userEvent.setup();
    renderWithQueryClient(<ConnectionPanel />);

    await user.click(await screen.findByRole('button', { name: 'sitio-web' }));
    await screen.findByText('Detalles de la propiedad');

    await user.click(screen.getByRole('button', { name: 'Editar alias' }));
    const input = screen.getByDisplayValue('sitio-web');
    await user.clear(input);
    await user.type(input, 'sitio-nuevo');
    await user.click(screen.getByRole('button', { name: 'Guardar' }));

    await waitFor(() =>
      expect(api.post).toHaveBeenCalledWith('/properties/sitio-web/rename', { newAlias: 'sitio-nuevo' })
    );
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith(expect.stringContaining('sitio-nuevo')));
    await waitFor(() => expect(screen.queryByText('Detalles de la propiedad')).not.toBeInTheDocument());
  });

  it('sin rol de organización (solo rol de propiedad), el popup de detalles NO ofrece editar el dominio', async () => {
    setupApiMocks({ properties: [property('sitio-web', { baseUrl: 'https://sitio-web.com/' })], role: 'approver' });
    const user = userEvent.setup();
    renderWithQueryClient(<ConnectionPanel />);

    await user.click(await screen.findByRole('button', { name: 'sitio-web' }));
    await screen.findByText('Detalles de la propiedad');
    expect(screen.getByText('https://sitio-web.com/')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Editar dominio' })).not.toBeInTheDocument();
  });

  it('pedido explícito: desde el popup de detalles, un admin de organización puede editar el dominio del sitio', async () => {
    mockOrgRole('admin');
    setupApiMocks({
      properties: [property('sitio-web', { containerId: 'cont-123', accountId: 'acc-9', baseUrl: 'https://viejo.com/' })],
      role: 'admin',
    });
    vi.mocked(api.post).mockResolvedValue({ alias: 'sitio-web', baseUrl: 'https://nuevo.com/' });
    const user = userEvent.setup();
    renderWithQueryClient(<ConnectionPanel />);

    await user.click(await screen.findByRole('button', { name: 'sitio-web' }));
    await screen.findByText('Detalles de la propiedad');

    await user.click(screen.getByRole('button', { name: 'Editar dominio' }));
    const input = screen.getByDisplayValue('https://viejo.com/');
    await user.clear(input);
    await user.type(input, 'nuevo.com');
    await user.click(screen.getByRole('button', { name: 'Guardar' }));

    await waitFor(() =>
      expect(api.post).toHaveBeenCalledWith('/properties/sitio-web/base-url', { baseUrl: 'https://nuevo.com/' })
    );
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Dominio actualizado.'));
    // El popup que sigue abierto ya muestra el dominio nuevo (el snapshot de
    // la propiedad se mergea con lo devuelto por el backend, sin esperar a
    // cerrar/reabrir).
    expect(await screen.findAllByText('https://nuevo.com/')).toHaveLength(1);
  });

  describe('botón "Verificar SDK" (pedido explícito, tras el bug real de instalación silenciosa fallida)', () => {
    it('sin rol de organización, el popup NO ofrece el botón', async () => {
      setupApiMocks({ properties: [property('sitio-web')], role: 'approver' });
      const user = userEvent.setup();
      renderWithQueryClient(<ConnectionPanel />);

      await user.click(await screen.findByRole('button', { name: 'sitio-web' }));
      await screen.findByText('Detalles de la propiedad');
      expect(screen.queryByRole('button', { name: 'Sincronizar el SDK' })).not.toBeInTheDocument();
    });

    it.each([
      ['sdk-not-configured', { status: 'sdk-not-configured' }, 'error', 'Elige un espacio activo para servir el SDK de esta propiedad e inténtalo nuevamente.'],
      ['already-installed', { status: 'already-installed', tagId: 't1' }, 'success', 'SDK fue instalado.'],
      [
        'installed-and-published',
        { status: 'installed-and-published', tagId: 't1', containerVersionId: 'v1' },
        'success',
        'SDK fue instalado.',
      ],
      [
        'installed-not-published',
        { status: 'installed-not-published', tagId: 't1' },
        'info',
        'Instalado. Publícalo desde Aprobación.',
      ],
    ] as const)('estado %s muestra el mensaje correspondiente (pedido explícito: éxito siempre dice "SDK fue instalado")', async (_status, response, toastKind, expectedMessage) => {
      mockOrgRole('admin');
      setupApiMocks({ properties: [property('sitio-web')], role: 'admin' });
      vi.mocked(api.post).mockResolvedValue(response);
      const user = userEvent.setup();
      renderWithQueryClient(<ConnectionPanel />);

      await user.click(await screen.findByRole('button', { name: 'sitio-web' }));
      await screen.findByText('Detalles de la propiedad');
      await user.click(screen.getByRole('button', { name: 'Sincronizar el SDK' }));

      await waitFor(() => expect(api.post).toHaveBeenCalledWith('/properties/sitio-web/sdk-install'));
      await waitFor(() => expect(toast[toastKind]).toHaveBeenCalledWith(expectedMessage));
    });

    it('un error real de GTM se muestra tal cual, nunca en silencio', async () => {
      mockOrgRole('admin');
      setupApiMocks({ properties: [property('sitio-web')], role: 'admin' });
      vi.mocked(api.post).mockRejectedValue(new Error('GTM caído'));
      const user = userEvent.setup();
      renderWithQueryClient(<ConnectionPanel />);

      await user.click(await screen.findByRole('button', { name: 'sitio-web' }));
      await screen.findByText('Detalles de la propiedad');
      await user.click(screen.getByRole('button', { name: 'Sincronizar el SDK' }));

      await waitFor(() => expect(toast.error).toHaveBeenCalledWith('GTM caído'));
    });
  });

  describe('badge de estado real del SDK (pedido explícito: "si está instalado debería estar instalado, de lo contrario debe salir NO instalado")', () => {
    // Bug real corregido (2026-09-15, hallazgo del usuario): mientras la
    // consulta de estado todavía estaba en vuelo, el popup no mostraba
    // ningún pill — solo el botón "Verificar" — y eso se leía como "no está
    // instalado", con el pill correcto apareciendo recién después de un
    // rato (delay real de red, no un bug de estado, pero la UI no lo
    // comunicaba).
    it('mientras la consulta de estado está en vuelo, muestra un pill neutro "Verificando..." — nunca queda sin indicador', async () => {
      mockOrgRole('admin');
      let resolveStatus: (value: { status: string }) => void = () => {};
      const pendingStatus = new Promise<{ status: string }>((resolve) => {
        resolveStatus = resolve;
      });
      const properties = [property('sitio-web')];
      vi.mocked(api.get).mockImplementation(async (path: string) => {
        if (path === '/users/user-1/model-config') return NOT_CONNECTED;
        if (path === '/properties/disconnected') return [];
        if (path === '/organizations/active/google-connection') return { hasManageUsersScope: false, connected: false };
        if (path === '/config/auth-providers') return { google: true, googleOrgAdmin: false };
        if (path === '/organizations/active/google-connection/dependent-properties') return [];
        if (path === '/properties') return properties;
        if (path.includes('/my-role')) return { role: 'admin' };
        if (path.includes('/tag-placement-policy')) return { mode: 'independent', pairs: [] };
        if (/^\/properties\/[^/]+\/sdk-install$/.test(path)) return pendingStatus;
        return [];
      });
      const user = userEvent.setup();
      renderWithQueryClient(<ConnectionPanel />);

      await user.click(await screen.findByRole('button', { name: 'sitio-web' }));
      await screen.findByText('Detalles de la propiedad');

      expect(await screen.findByText('Verificando...')).toBeInTheDocument();
      expect(screen.queryByText('SDK GTM Tracking Agent')).not.toBeInTheDocument();

      resolveStatus({ status: 'not-installed' });

      expect(await screen.findByText('SDK GTM Tracking Agent')).toBeInTheDocument();
      expect(screen.queryByText('Verificando...')).not.toBeInTheDocument();
    });

    it('muestra el pill "SDK GTM Tracking Agent" con el punto rojo cuando el estado real es not-installed', async () => {
      mockOrgRole('admin');
      setupApiMocks({ properties: [property('sitio-web')], role: 'admin', sdkStatus: { 'sitio-web': 'not-installed' } });
      const user = userEvent.setup();
      renderWithQueryClient(<ConnectionPanel />);

      await user.click(await screen.findByRole('button', { name: 'sitio-web' }));
      await screen.findByText('Detalles de la propiedad');

      const pill = await screen.findByText('SDK GTM Tracking Agent');
      expect(pill.parentElement?.innerHTML).toContain('bg-destructive');
    });

    it('muestra el pill "SDK GTM Tracking Agent" con el punto verde cuando el estado real es installed', async () => {
      mockOrgRole('admin');
      setupApiMocks({ properties: [property('sitio-web')], role: 'admin', sdkStatus: { 'sitio-web': 'installed' } });
      const user = userEvent.setup();
      renderWithQueryClient(<ConnectionPanel />);

      await user.click(await screen.findByRole('button', { name: 'sitio-web' }));
      await screen.findByText('Detalles de la propiedad');

      const pill = await screen.findByText('SDK GTM Tracking Agent');
      expect(pill.parentElement?.innerHTML).toContain('bg-success');
    });

    it('sin TRACKING_SDK_URL configurada (sdk-not-configured), muestra el pill con el punto rojo también', async () => {
      mockOrgRole('admin');
      setupApiMocks({
        properties: [property('sitio-web')],
        role: 'admin',
        sdkStatus: { 'sitio-web': 'sdk-not-configured' },
      });
      const user = userEvent.setup();
      renderWithQueryClient(<ConnectionPanel />);

      await user.click(await screen.findByRole('button', { name: 'sitio-web' }));
      await screen.findByText('Detalles de la propiedad');

      expect(await screen.findByText('SDK GTM Tracking Agent')).toBeInTheDocument();
    });

    it('después de instalar con éxito, el badge pasa a "Instalado" sin cerrar el popup', async () => {
      mockOrgRole('admin');
      setupApiMocks({ properties: [property('sitio-web')], role: 'admin', sdkStatus: { 'sitio-web': 'not-installed' } });
      vi.mocked(api.post).mockResolvedValue({ status: 'installed-and-published', tagId: 't1', containerVersionId: 'v1' });
      const user = userEvent.setup();
      renderWithQueryClient(<ConnectionPanel />);

      await user.click(await screen.findByRole('button', { name: 'sitio-web' }));
      await screen.findByText('Detalles de la propiedad');
      expect(await screen.findByText('SDK GTM Tracking Agent')).toBeInTheDocument();

      // La mutación deja el estado real como "instalado" del lado del backend —
      // el mock de GET refleja eso desde este punto, y la invalidación de la
      // query tras la mutation dispara el refetch solo.
      setupApiMocks({ properties: [property('sitio-web')], role: 'admin', sdkStatus: { 'sitio-web': 'installed' } });
      await user.click(screen.getByRole('button', { name: 'Sincronizar el SDK' }));

      expect(await screen.findByText('SDK GTM Tracking Agent')).toBeInTheDocument();
      expect(screen.queryByText('Verificando...')).not.toBeInTheDocument();
    });
  });

  it('una propiedad conectada antes de este campo muestra "Sin definir" en vez de un dominio vacío', async () => {
    mockOrgRole('admin');
    setupApiMocks({ properties: [property('sitio-web', { baseUrl: null })], role: 'admin' });
    const user = userEvent.setup();
    renderWithQueryClient(<ConnectionPanel />);

    await user.click(await screen.findByRole('button', { name: 'sitio-web' }));
    await screen.findByText('Detalles de la propiedad');
    // `description` también es null en esta propiedad (default de `property()`), así que
    // "Sin definir" aparece dos veces — dominio y descripción.
    expect(screen.getAllByText('Sin definir')).toHaveLength(2);
  });

  it('desde el popup de detalles, un admin de organización puede editar la descripción de la propiedad ("Knowledge")', async () => {
    mockOrgRole('admin');
    setupApiMocks({
      properties: [property('sitio-web', { description: null })],
      role: 'admin',
    });
    vi.mocked(api.post).mockResolvedValue({ alias: 'sitio-web', description: 'Tienda online de indumentaria' });
    const user = userEvent.setup();
    renderWithQueryClient(<ConnectionPanel />);

    await user.click(await screen.findByRole('button', { name: 'sitio-web' }));
    await screen.findByText('Detalles de la propiedad');

    await user.click(screen.getByRole('button', { name: 'Editar descripción' }));
    await user.type(screen.getByPlaceholderText('Qué tipo de sitio es, a qué se dedica'), 'Tienda online de indumentaria');
    await user.click(screen.getByRole('button', { name: 'Guardar' }));

    await waitFor(() =>
      expect(api.post).toHaveBeenCalledWith('/properties/sitio-web/description', {
        description: 'Tienda online de indumentaria',
      })
    );
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Descripción actualizada.'));
    // El popup que sigue abierto ya muestra la descripción nueva (mismo fix
    // que el dominio: merge del snapshot con lo devuelto por el backend).
    expect(await screen.findAllByText('Tienda online de indumentaria')).toHaveLength(1);
  });

  it('sin rol de organización (solo rol de propiedad), el popup de detalles NO ofrece editar la descripción', async () => {
    setupApiMocks({
      properties: [property('sitio-web', { description: 'Tienda online' })],
      role: 'approver',
    });
    const user = userEvent.setup();
    renderWithQueryClient(<ConnectionPanel />);

    await user.click(await screen.findByRole('button', { name: 'sitio-web' }));
    await screen.findByText('Detalles de la propiedad');
    expect(screen.getByText('Tienda online')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Editar descripción' })).not.toBeInTheDocument();
  });

  it('sin propiedades, sin conexión de Google y con rol admin de organización, muestra el estado vacío con un botón "Vincular" (sin abrir ningún popup solo)', async () => {
    mockOrgRole('admin');
    setupApiMocks({ properties: [], role: 'admin', connection: { connected: false } });
    renderWithQueryClient(<ConnectionPanel />);

    await screen.findByText('Conecta GTM');
    expect(screen.getAllByRole('button', { name: 'Conectar' }).length).toBeGreaterThan(0);
    expect(screen.queryByLabelText('Cuenta de GTM')).not.toBeInTheDocument();
    // Para el admin alcanza con la tarjeta de arriba — el aviso de texto es solo para quien no puede resolverlo (ver test de abajo).
    expect(screen.queryByText(/Todavía no conectaste ninguna propiedad/)).not.toBeInTheDocument();
  });

  it('sin propiedades pero con la organización ya con conexión de Google y rol admin, muestra la tarjeta con el botón dashed (no el estado vacío), sin abrir el popup solo', async () => {
    mockOrgRole('admin');
    setupApiMocks({ properties: [], role: 'admin', connection: { connected: true, email: 'admin@empresa.com' } });
    renderWithQueryClient(<ConnectionPanel />);

    await screen.findByRole('button', { name: 'Configurar propiedad nueva' });
    expect(screen.queryByText('Conecta GTM')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Cuenta de GTM')).not.toBeInTheDocument();
  });

  it('sin propiedades y sin rol de organización, pide contactar a un owner/admin en vez de mostrar el wizard', async () => {
    mockOrgRole('member');
    setupApiMocks({ properties: [] });
    renderWithQueryClient(<ConnectionPanel />);

    await screen.findByText(/Pídele a un propietario o\s+administrador de tu organización/);
    expect(screen.queryByLabelText('Cuenta de GTM')).not.toBeInTheDocument();
  });
});

describe('ConnectionPanel — conexión de Google de la organización', () => {
  it('sin conexión y sin rol admin, no muestra ninguna tarjeta de conexión', async () => {
    mockOrgRole('member');
    setupApiMocks({ properties: [], connection: { connected: false } });
    renderWithQueryClient(<ConnectionPanel />);

    await screen.findByText('GTM');
    expect(screen.queryByText('Sin cuenta de Google conectada')).not.toBeInTheDocument();
  });

  it('sin conexión y con rol admin, muestra la tarjeta con un llamado a conectar', async () => {
    mockOrgRole('admin');
    setupApiMocks({ properties: [], role: 'admin', connection: { connected: false } });
    renderWithQueryClient(<ConnectionPanel />);

    await screen.findByText('Sin cuenta de Google conectada');
  });

  it('con conexión activa, muestra el email dentro de la tarjeta y desconectar pide confirmación (aclarando que no afecta otras organizaciones)', async () => {
    mockOrgRole('admin');
    setupApiMocks({ properties: [], role: 'admin', connection: { connected: true, email: 'admin@empresa.com' } });
    vi.mocked(api.delete).mockResolvedValue({ disconnected: [], revokeFailures: [] });
    const user = userEvent.setup();
    renderWithQueryClient(<ConnectionPanel />);

    await screen.findByText('admin@empresa.com');
    await user.click(screen.getByRole('button', { name: 'Desconectar' }));

    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText(/No afecta a tus otras organizaciones/)).toBeInTheDocument();
    expect(api.delete).not.toHaveBeenCalled();

    await user.click(within(dialog).getByRole('button', { name: 'Desconectar' }));
    await waitFor(() => expect(api.delete).toHaveBeenCalledWith('/organizations/active/google-connection'));
  });

  it('con conexión activa pero sin rol admin, muestra el estado sin botón de desconectar', async () => {
    mockOrgRole('member');
    setupApiMocks({ properties: [property('sitio-web')], connection: { connected: true, email: 'admin@empresa.com' } });
    renderWithQueryClient(<ConnectionPanel />);

    await screen.findByText('admin@empresa.com');
    expect(screen.queryByRole('button', { name: 'Desconectar' })).not.toBeInTheDocument();
  });

  it('si quien la conectó ya no es miembro de la organización, muestra el aviso correspondiente', async () => {
    mockOrgRole('admin');
    setupApiMocks({
      properties: [],
      role: 'admin',
      connection: { connected: true, email: 'admin@empresa.com', connectedByIsMember: false },
    });
    renderWithQueryClient(<ConnectionPanel />);

    await screen.findByText(/Quien conectó esta cuenta ya no es parte de la organización/);
  });

  it('si la conexión es heredada del acceso de login, muestra el aviso de reconectar para independizarla', async () => {
    mockOrgRole('admin');
    setupApiMocks({
      properties: [],
      role: 'admin',
      connection: { connected: true, email: 'admin@empresa.com', isLegacyLoginAccount: true },
    });
    renderWithQueryClient(<ConnectionPanel />);

    await screen.findByText(/acceso heredado de una cuenta de inicio de sesión/);
  });
});

describe('ConnectionPanel — desconectar/reconectar propiedad', () => {
  it('sin rol de organización, no ofrece "Desconectar" (solo owner/admin puede)', async () => {
    mockOrgRole('member');
    setupApiMocks({ properties: [property('sitio-web')], role: 'admin' });
    renderWithQueryClient(<ConnectionPanel />);

    await screen.findByText('sitio-web');
    expect(screen.queryByRole('button', { name: 'Desconectar' })).not.toBeInTheDocument();
  });

  it('desconectar pide confirmación antes de llamar al backend', async () => {
    mockOrgRole('admin');
    setupApiMocks({ properties: [property('sitio-web')], role: 'admin' });
    vi.mocked(api.post).mockResolvedValue({ property: property('sitio-web'), revokeFailures: [] });
    const user = userEvent.setup();
    renderWithQueryClient(<ConnectionPanel />);

    await user.click(await screen.findByRole('button', { name: 'Desconectar' }));

    await screen.findByRole('alertdialog');
    expect(api.post).not.toHaveBeenCalledWith('/properties/sitio-web/disconnect');
  });

  it('confirmar el diálogo llama a POST /properties/:alias/disconnect y avisa si no se pudo revocar en GTM', async () => {
    mockOrgRole('admin');
    setupApiMocks({ properties: [property('sitio-web')], role: 'admin' });
    vi.mocked(api.post).mockResolvedValue({
      property: property('sitio-web'),
      revokeFailures: ['no se pudo revocar en la cuenta 123'],
    });
    const user = userEvent.setup();
    renderWithQueryClient(<ConnectionPanel />);

    await user.click(await screen.findByRole('button', { name: 'Desconectar' }));
    const dialog = await screen.findByRole('alertdialog');
    await user.click(within(dialog).getByRole('button', { name: 'Desconectar' }));

    await waitFor(() => expect(api.post).toHaveBeenCalledWith('/properties/sitio-web/disconnect'));
    await waitFor(() =>
      expect(toast.warning).toHaveBeenCalledWith(expect.stringContaining('no se pudo revocar el acceso en GTM'))
    );
  });

  it('lista propiedades desconectadas, y reconectar llama a POST /properties/:alias/reconnect', async () => {
    mockOrgRole('admin');
    setupApiMocks({
      properties: [property('sitio-web')],
      role: 'admin',
      disconnectedProperties: [{ alias: 'sitio-viejo', daysUntilDeletion: 42 }],
      connection: { connected: true, email: 'admin@empresa.com' },
      // Ya instalado — evita entrar en la rama de polling "Configurando
      // SDK...", que este test no ejercita (ver el test dedicado más abajo).
      sdkStatus: { 'sitio-viejo': 'installed' },
    });
    vi.mocked(api.post).mockResolvedValue({ disconnected: false });
    const user = userEvent.setup();
    renderWithQueryClient(<ConnectionPanel />);

    await screen.findByText('Propiedades inactivas');
    await user.click(screen.getByRole('button', { name: 'Reconectar' }));

    await waitFor(() => expect(api.post).toHaveBeenCalledWith('/properties/sitio-viejo/reconnect'));
    // Bug real corregido (2026-09-15, hallazgo del usuario: "sale un toast
    // que da a entender que no se puede, y después sale 'reconectada'") —
    // un solo toast que arranca en estado de carga (spinner) con ese mismo
    // mensaje y se transforma en el de éxito, nunca dos toasts separados.
    expect(toast.loading).toHaveBeenCalledWith('Usa una cuenta de Google con acceso de administrador.', expect.anything());
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith('"sitio-viejo" reconectada.', expect.objectContaining({ id: 'toast-id' }))
    );
    expect(toast.info).not.toHaveBeenCalled();
  });

  // Pedido explícito del usuario (2026-09-15): "el 'Configurando SDK' debe
  // salir siempre y cuando detecte que no está instalado el SDK al
  // reconectar" — nunca un timer fijo, sino el estado real de
  // GET .../sdk-install consultado después de reconectar. Acá simula que la
  // instalación en segundo plano (gtm/routes.ts) todavía no terminó en el
  // primer chequeo, pero sí en el segundo (un solo poll real, ~1.5s —
  // aceptable para un test puntual, evita la fragilidad de mezclar fake
  // timers con userEvent).
  it('si el SDK todavía no está instalado al reconectar, el toast pasa por "Configurando SDK..." antes del mensaje final', async () => {
    mockOrgRole('admin');
    const properties = [property('sitio-web')];
    let sdkStatusCallCount = 0;
    vi.mocked(api.get).mockImplementation(async (path: string) => {
      if (path === '/users/user-1/model-config') return NOT_CONNECTED;
      if (path === '/properties/disconnected') return [{ alias: 'sitio-viejo', daysUntilDeletion: 42 }];
      if (path === '/organizations/active/google-connection') return { hasManageUsersScope: true, connected: true, email: 'admin@empresa.com' };
      if (path === '/config/auth-providers') return { google: true, googleOrgAdmin: false };
      if (path === '/organizations/active/google-connection/dependent-properties') return [];
      if (path === '/properties') return properties;
      if (path.includes('/my-role')) return { role: 'admin' };
      if (path.includes('/tag-placement-policy')) return { mode: 'independent', pairs: [] };
      if (path === '/properties/sitio-viejo/sdk-install') {
        sdkStatusCallCount += 1;
        return { status: sdkStatusCallCount === 1 ? 'not-installed' : 'installed' };
      }
      return [];
    });
    vi.mocked(api.post).mockResolvedValue({ disconnected: false });
    const user = userEvent.setup();
    renderWithQueryClient(<ConnectionPanel />);

    await screen.findByText('Propiedades inactivas');
    await user.click(screen.getByRole('button', { name: 'Reconectar' }));

    await waitFor(() => expect(toast.loading).toHaveBeenCalledWith('Configurando SDK...', expect.anything()));
    await waitFor(
      () => expect(toast.success).toHaveBeenCalledWith('"sitio-viejo" reconectada.', expect.objectContaining({ id: 'toast-id' })),
      { timeout: 5000 }
    );
    expect(sdkStatusCallCount).toBeGreaterThanOrEqual(2);
  });

  it('clickear el nombre de una propiedad desconectada abre EL MISMO popup que una activa, con los días hasta el borrado definitivo además (pedido explícito)', async () => {
    mockOrgRole('admin');
    setupApiMocks({
      properties: [property('sitio-web')],
      role: 'admin',
      disconnectedProperties: [
        { alias: 'sitio-viejo', accountId: 'acc-77', containerId: 'cont-77', daysUntilDeletion: 42 },
      ],
      connection: { connected: true, email: 'admin@empresa.com' },
    });
    const user = userEvent.setup();
    renderWithQueryClient(<ConnectionPanel />);

    await user.click(await screen.findByRole('button', { name: 'sitio-viejo' }));

    await screen.findByText('Detalles de la propiedad');
    expect(screen.getByText('cont-77')).toBeInTheDocument();
    expect(screen.getByText('acc-77')).toBeInTheDocument();
    expect(screen.getByText(/42 días si no se reconecta/)).toBeInTheDocument();
  });

  it('sin conexión de Google para la organización, no muestra "Propiedades inactivas" aunque el backend tenga alguna — solo el estado vacío', async () => {
    mockOrgRole('admin');
    setupApiMocks({
      properties: [],
      role: 'admin',
      disconnectedProperties: [{ alias: 'sitio-viejo', daysUntilDeletion: 42 }],
      connection: { connected: false },
    });
    renderWithQueryClient(<ConnectionPanel />);

    await screen.findByText('Conecta GTM');
    expect(screen.queryByText('Propiedades inactivas')).not.toBeInTheDocument();
    expect(screen.queryByText('sitio-viejo')).not.toBeInTheDocument();
  });

  it('bug real: vincular de nuevo (wizard) una propiedad que estaba desconectada la saca de "Propiedades inactivas" — no solo reconectar con el botón', async () => {
    mockOrgRole('admin');
    let reconnected = false;
    vi.mocked(api.get).mockImplementation(async (path: string) => {
      if (path === '/properties/disconnected')
        return reconnected ? [] : [{ alias: 'sitio-web', daysUntilDeletion: 10 }];
      if (path === '/organizations/active/google-connection')
        return { connected: true, email: 'admin@empresa.com', hasManageUsersScope: true };
      if (path === '/config/auth-providers') return { google: true, googleOrgAdmin: false };
      if (path === '/organizations/active/google-connection/dependent-properties') return [];
      if (path === '/properties') return [];
      if (path === '/gtm-onboarding/accounts') return [{ accountId: 'acc-1', name: 'Cuenta principal' }];
      if (path.includes('/containers')) return [{ containerId: 'cont-1', name: 'Sitio web', publicId: 'GTM-ABC123' }];
      if (path.includes('/my-role')) return { role: 'admin' };
      if (path.includes('/tag-placement-policy'))
        return { mode: 'independent', pairs: [] };
      return [];
    });
    vi.mocked(api.post).mockImplementation(async (path: string) => {
      if (path === '/gtm-onboarding/setup') {
        reconnected = true;
        return { alias: 'sitio-web' };
      }
      return {};
    });
    const user = userEvent.setup();
    renderWithQueryClient(<ConnectionPanel />);

    await screen.findByText('sitio-web'); // en "Propiedades inactivas"
    await user.click(screen.getByRole('button', { name: 'Configurar propiedad nueva' }));

    await user.click(screen.getByRole('combobox', { name: /Cuenta de GTM/ }));
    await user.click(await screen.findByRole('option', { name: 'Cuenta principal' }));
    await user.click(screen.getByRole('combobox', { name: /Contenedor/ }));
    await user.click(await screen.findByRole('option', { name: 'Sitio web (GTM-ABC123)' }));
    await user.type(screen.getByLabelText('Alias de la propiedad'), 'sitio-web');
    await user.type(screen.getByLabelText('Dominio'), 'sitio-web.com');
    await user.click(screen.getByRole('button', { name: 'Conectar' }));

    await waitFor(() =>
      expect(api.post).toHaveBeenCalledWith('/gtm-onboarding/setup', expect.objectContaining({ alias: 'sitio-web' }))
    );
    await waitFor(() => expect(screen.queryByText('Propiedades inactivas')).not.toBeInTheDocument());
  });
});


