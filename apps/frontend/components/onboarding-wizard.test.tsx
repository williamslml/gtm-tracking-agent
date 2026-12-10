/**
 * Wizard self-service que reemplaza dos pasos que antes eran manuales:
 * otorgar permisos Edit/Publish a las Service Accounts en un contenedor real
 * de GTM, y registrar la propiedad (ARCHITECTURE.md 12.1). Solo visible para
 * owner/admin de organización — el backend (`requireOrgAdmin`) vuelve a
 * chequear esto siempre, acá solo se prueba que la UI no ofrezca un flujo
 * que va a fallar, y que la cadena de mutations (crear contenedor → setup)
 * llame a las rutas correctas en el orden correcto.
 *
 * Desde el rediseño de conexión por organización (ARCHITECTURE.md 13.7), el
 * gate ya no es "mi cuenta de Google tiene el scope" sino "esta organización
 * tiene una conexión de Google con el scope de administrar usuarios de
 * GTM" (`/organizations/active/google-connection`). Sin ninguna conexión,
 * cualquier trigger conecta DIRECTO, sin abrir el popup "Vincular
 * propiedad" (pedido explícito: "apenas le dé a vincular debe salir lo de
 * GTM para conectar, sin popup").
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithQueryClient } from '../test-utils';
import { GoogleConnectionClaimer, OnboardingWizard } from './onboarding-wizard';
import { api } from '../lib/api-client';
import { authClient } from '../lib/auth-client';
import { setDemoMode } from '../lib/demo-mode';
import { toast } from 'sonner';

vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn(), info: vi.fn(), warning: vi.fn() } }));
vi.mock('../lib/api-client', () => ({ api: { get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn() } }));
vi.mock('../lib/auth-client', () => ({
  authClient: { useActiveMemberRole: vi.fn(), useSession: vi.fn(), linkSocial: vi.fn() },
}));

const routerReplace = vi.fn();
let claimParam: string | null = null;
vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(claimParam ? { googleOrgConnection: claimParam } : {}),
  useRouter: () => ({ replace: routerReplace, push: vi.fn() }),
  usePathname: () => '/settings',
}));

function mockRole(role: 'owner' | 'admin' | 'member' | null) {
  vi.mocked(authClient.useActiveMemberRole).mockReturnValue({ data: role ? { role } : null } as ReturnType<
    typeof authClient.useActiveMemberRole
  >);
}

/**
 * `/organizations/active/google-connection` + `/config/auth-providers` —
 * helper para no repetir esos dos paths a mano en cada test. Los demás
 * paths pasan por `otherPaths` (default: array vacío, éxito).
 */
// `hasManageUsersScope` sigue a `connected` por default — la mayoría de los
// tests que llaman `mockConnection(true, ...)` están probando el camino
// feliz (conexión activa Y con el scope de administrar usuarios de GTM). El
// caso puntual de "conectada pero SIN ese scope" tiene su propio test más
// abajo, pasando el tercer argumento en `false`.
function mockConnection(connected: boolean, otherPaths?: (path: string) => unknown, hasManageUsersScope = connected) {
  vi.mocked(api.get).mockImplementation(async (path: string) => {
    if (path === '/organizations/active/google-connection') return { connected, hasManageUsersScope };
    if (path === '/config/auth-providers') return { google: true, googleOrgAdmin: false };
    if (path.endsWith('/container-role')) {
      return { propertyAlias: 'sitio-web', role: null, confirmed: false, confirmedAt: null, confirmedBy: null, scope: { type: 'domain', host: 'sitio-web.com', routes: [] }, receivesFrom: [] };
    }
    if (path === '/organizations/active/container-roles') return { roles: [], conflicts: [] };
    if (otherPaths) {
      const result = otherPaths(path);
      if (result !== undefined) return result;
    }
    return [];
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  claimParam = null;
  vi.mocked(authClient.useSession).mockReturnValue({ data: null, isPending: false } as unknown as ReturnType<
    typeof authClient.useSession
  >);
});

describe('OnboardingWizard', () => {
  it('no renderiza nada sin rol owner/admin de organización', () => {
    mockRole('member');
    mockConnection(false);
    const { container } = renderWithQueryClient(<OnboardingWizard />);
    expect(container).toBeEmptyDOMElement();
  });

  it('con rol admin, muestra el botón para iniciar el wizard', () => {
    mockRole('admin');
    mockConnection(false);
    renderWithQueryClient(<OnboardingWizard />);
    expect(screen.getByRole('button', { name: 'Configurar propiedad nueva' })).toBeInTheDocument();
  });

  it('con variant="icon" y la organización ya con conexión de Google, muestra un botón chico de "+" que abre el popup con el selector', async () => {
    mockRole('admin');
    mockConnection(true);
    const user = userEvent.setup();
    renderWithQueryClient(<OnboardingWizard variant="icon" />);

    expect(screen.queryByRole('button', { name: 'Configurar propiedad nueva' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Configurar otra propiedad' }));
    await screen.findByText('Conectar propiedad');
    await waitFor(() => expect(screen.getByLabelText('Cuenta de GTM')).toBeInTheDocument());
  });

  it('con variant="cta" y la organización sin conexión de Google, clickear "Vincular" conecta directo — sin mostrar ningún popup', async () => {
    mockRole('admin');
    mockConnection(false);
    vi.mocked(authClient.linkSocial).mockResolvedValue({ error: null } as Awaited<
      ReturnType<typeof authClient.linkSocial>
    >);
    const user = userEvent.setup();
    renderWithQueryClient(<OnboardingWizard variant="cta" />);

    await user.click(screen.getByRole('button', { name: 'Conectar' }));

    await waitFor(() =>
      expect(authClient.linkSocial).toHaveBeenCalledWith(
        expect.objectContaining({ provider: 'google', callbackURL: '/settings?googleOrgConnection=1' })
      )
    );
    expect(screen.queryByText('Conectar propiedad')).not.toBeInTheDocument();
  });

  it('si el Client dedicado está configurado (`googleOrgAdmin: true`), usa el provider `gtm-org-admin` en vez del camino heredado', async () => {
    mockRole('admin');
    vi.mocked(api.get).mockImplementation(async (path: string) => {
      if (path === '/organizations/active/google-connection') return { connected: false };
      if (path === '/config/auth-providers') return { google: true, googleOrgAdmin: true };
      return [];
    });
    vi.mocked(authClient.linkSocial).mockResolvedValue({ error: null } as Awaited<
      ReturnType<typeof authClient.linkSocial>
    >);
    const user = userEvent.setup();
    renderWithQueryClient(<OnboardingWizard variant="cta" />);

    await user.click(screen.getByRole('button', { name: 'Conectar' }));

    await waitFor(() =>
      expect(authClient.linkSocial).toHaveBeenCalledWith(
        expect.objectContaining({ provider: 'gtm-org-admin', callbackURL: '/settings?googleOrgConnection=1' })
      )
    );
  });

  it('con variant="cta" y la organización ya con conexión, clickear "Vincular" sí abre el popup con el selector', async () => {
    mockRole('admin');
    mockConnection(true);
    const user = userEvent.setup();
    renderWithQueryClient(<OnboardingWizard variant="cta" />);

    await user.click(screen.getByRole('button', { name: 'Conectar' }));
    await screen.findByText('Conectar propiedad');
    await waitFor(() => expect(screen.getByLabelText('Cuenta de GTM')).toBeInTheDocument());
  });

  it('sin conexión de Google para la organización, nunca abre ni conecta solo — espera el click en "Vincular"', async () => {
    mockRole('owner');
    mockConnection(false);
    renderWithQueryClient(<OnboardingWizard variant="cta" />);

    await screen.findByRole('button', { name: 'Conectar' });
    expect(screen.queryByText('Conectar propiedad')).not.toBeInTheDocument();
    expect(authClient.linkSocial).not.toHaveBeenCalled();
  });

  it('con conexión activa y sin propiedades, tampoco abre el popup solo — el estado vacío espera el click en "Vincular"', async () => {
    mockRole('owner');
    mockConnection(true);
    renderWithQueryClient(<OnboardingWizard variant="cta" />);

    await screen.findByRole('button', { name: 'Conectar' });
    expect(screen.queryByText('Conectar propiedad')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Cuenta de GTM')).not.toBeInTheDocument();
  });

  it('bug real: "+" con una propiedad ya conectada, pero la conexión de la organización SIN el scope de administrar usuarios de GTM — va directo a Google, nunca se queda mostrando el mensaje sin formulario', async () => {
    mockRole('owner');
    // El punto de este test es que YA SABEMOS de antemano (hasManageUsersScope
    // en la respuesta de /organizations/active/google-connection) que falta
    // el scope — a diferencia del test de abajo, acá el popup nunca debería
    // llegar a abrirse ni mostrar el mensaje.
    mockConnection(true, undefined, false);
    vi.mocked(authClient.linkSocial).mockResolvedValue({ error: null } as Awaited<
      ReturnType<typeof authClient.linkSocial>
    >);
    const user = userEvent.setup();
    renderWithQueryClient(<OnboardingWizard variant="icon" />);

    await user.click(screen.getByRole('button', { name: 'Configurar otra propiedad' }));

    await waitFor(() =>
      expect(authClient.linkSocial).toHaveBeenCalledWith(expect.objectContaining({ provider: 'google' }))
    );
    expect(screen.queryByText('Conectar propiedad')).not.toBeInTheDocument();
    expect(screen.queryByText(/Hace falta conectar/)).not.toBeInTheDocument();
  });

  it('si el popup YA está abierto y recién ahí falla /gtm-onboarding/accounts (ej. el scope se revocó del lado de Google sin que la app se enterara todavía), lo muestra solo como información', async () => {
    mockRole('owner');
    mockConnection(true, (path) => {
      if (path === '/gtm-onboarding/accounts') throw new Error('sin permiso de administrar usuarios de GTM');
      return undefined;
    });
    const user = userEvent.setup();
    renderWithQueryClient(<OnboardingWizard />);

    // handleOpen ya sabía de antemano (hasManageUsersScope) que el scope
    // estaba bien, así que el trigger SÍ abre el popup — recién ADENTRO
    // falla la llamada real a GTM. Este mensaje es solo informativo — el
    // punto real de reintentar es cerrar y volver a clickear el trigger,
    // que vuelve a evaluar handleOpen desde cero.
    await user.click(screen.getByRole('button', { name: 'Configurar propiedad nueva' }));
    await screen.findByText(/Hace falta conectar/);
    expect(screen.queryByLabelText('Cuenta de GTM')).not.toBeInTheDocument();
  });

  it('con propiedades que dependen de la conexión de Google actual de la organización, pide confirmar ANTES de mandar a la pantalla de Google', async () => {
    mockRole('owner');
    // hasManageUsersScope: false — handleOpen llama a handleConnect()
    // directo desde el click del trigger (nunca llega a abrir el popup).
    mockConnection(
      true,
      (path) => {
        if (path === '/organizations/active/google-connection/dependent-properties') {
          return [{ alias: 'sitio-viejo' }, { alias: 'sitio-viejo-2' }];
        }
        return undefined;
      },
      false
    );
    vi.mocked(authClient.linkSocial).mockResolvedValue({ error: null } as Awaited<
      ReturnType<typeof authClient.linkSocial>
    >);
    const user = userEvent.setup();
    renderWithQueryClient(<OnboardingWizard />);

    await user.click(screen.getByRole('button', { name: 'Configurar propiedad nueva' }));

    await screen.findByText(/sitio-viejo, sitio-viejo-2/);
    expect(screen.getByText(/Solo afecta a esta organización/)).toBeInTheDocument();
    expect(authClient.linkSocial).not.toHaveBeenCalled();
    expect(screen.queryByText('Conectar propiedad')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Continuar' }));
    await waitFor(() =>
      expect(authClient.linkSocial).toHaveBeenCalledWith(expect.objectContaining({ provider: 'google' }))
    );
  });

  it('el flujo completo con un contenedor existente registra la propiedad con el containerId elegido', async () => {
    mockRole('owner');
    mockConnection(true, (path) => {
      if (path === '/gtm-onboarding/accounts') return [{ accountId: 'acc-1', name: 'Cuenta principal' }];
      if (path.includes('/containers')) return [{ containerId: 'cont-1', name: 'Sitio web', publicId: 'GTM-ABC123' }];
      return undefined;
    });
    vi.mocked(api.post).mockResolvedValue({ alias: 'sitio-web' });
    const user = userEvent.setup();
    renderWithQueryClient(<OnboardingWizard />);

    await user.click(screen.getByRole('button', { name: 'Configurar propiedad nueva' }));
    await user.click(screen.getByRole('combobox', { name: /Cuenta de GTM/ }));
    await user.click(await screen.findByRole('option', { name: 'Cuenta principal' }));

    await user.click(screen.getByRole('combobox', { name: /Contenedor/ }));
    await user.click(await screen.findByRole('option', { name: 'Sitio web (GTM-ABC123)' }));

    await user.type(screen.getByLabelText('Alias de la propiedad'), 'sitio-web');
    await user.type(screen.getByLabelText('Dominio'), 'sitio-web.com');
    await user.click(screen.getByRole('button', { name: 'Conectar' }));

    await waitFor(() =>
      expect(api.post).toHaveBeenCalledWith('/gtm-onboarding/setup', {
        alias: 'sitio-web',
        accountId: 'acc-1',
        containerId: 'cont-1',
        baseUrl: 'https://sitio-web.com/',
      })
    );
    expect(api.post).not.toHaveBeenCalledWith('/gtm-containers', expect.anything());
    // Paso siguiente: elegir qué hace el contenedor, con la detección corriendo sola.
    expect(await screen.findByText('¿Qué hace esta propiedad?')).toBeInTheDocument();
    await waitFor(() => expect(api.post).toHaveBeenCalledWith('/properties/sitio-web/container-detection', {}));
  });

  it('el dominio es obligatorio (pedido explícito) — "Conectar" queda deshabilitado sin él, aunque el resto esté completo', async () => {
    mockRole('owner');
    mockConnection(true, (path) => {
      if (path === '/gtm-onboarding/accounts') return [{ accountId: 'acc-1', name: 'Cuenta principal' }];
      if (path.includes('/containers')) return [{ containerId: 'cont-1', name: 'Sitio web', publicId: 'GTM-ABC123' }];
      return undefined;
    });
    const user = userEvent.setup();
    renderWithQueryClient(<OnboardingWizard />);

    await user.click(screen.getByRole('button', { name: 'Configurar propiedad nueva' }));
    await user.click(screen.getByRole('combobox', { name: /Cuenta de GTM/ }));
    await user.click(await screen.findByRole('option', { name: 'Cuenta principal' }));
    await user.click(screen.getByRole('combobox', { name: /Contenedor/ }));
    await user.click(await screen.findByRole('option', { name: 'Sitio web (GTM-ABC123)' }));
    await user.type(screen.getByLabelText('Alias de la propiedad'), 'sitio-web');

    expect(screen.getByRole('button', { name: 'Conectar' })).toBeDisabled();
    expect(api.post).not.toHaveBeenCalledWith('/gtm-onboarding/setup', expect.anything());
  });

  it('un dominio que no es una URL válida ni con https:// agregado muestra un error, sin llamar a la API', async () => {
    mockRole('owner');
    mockConnection(true, (path) => {
      if (path === '/gtm-onboarding/accounts') return [{ accountId: 'acc-1', name: 'Cuenta principal' }];
      if (path.includes('/containers')) return [{ containerId: 'cont-1', name: 'Sitio web', publicId: 'GTM-ABC123' }];
      return undefined;
    });
    const user = userEvent.setup();
    renderWithQueryClient(<OnboardingWizard />);

    await user.click(screen.getByRole('button', { name: 'Configurar propiedad nueva' }));
    await user.click(screen.getByRole('combobox', { name: /Cuenta de GTM/ }));
    await user.click(await screen.findByRole('option', { name: 'Cuenta principal' }));
    await user.click(screen.getByRole('combobox', { name: /Contenedor/ }));
    await user.click(await screen.findByRole('option', { name: 'Sitio web (GTM-ABC123)' }));
    await user.type(screen.getByLabelText('Alias de la propiedad'), 'sitio-web');
    await user.type(screen.getByLabelText('Dominio'), 'no es una url');
    await user.click(screen.getByRole('button', { name: 'Conectar' }));

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Ingresa una URL válida, por ejemplo https://tusitio.com.'));
    expect(api.post).not.toHaveBeenCalledWith('/gtm-onboarding/setup', expect.anything());
  });

  it('bug real: "le di a agregar y me siguió saliendo la misma propiedad" — si el contenedor elegido ya está conectado, el toast avisa claramente en vez de fallar en silencio', async () => {
    mockRole('owner');
    mockConnection(true, (path) => {
      if (path === '/gtm-onboarding/accounts') return [{ accountId: 'acc-1', name: 'Cuenta principal' }];
      if (path.includes('/containers')) return [{ containerId: 'cont-1', name: 'Sitio web', publicId: 'GTM-ABC123' }];
      return undefined;
    });
    vi.mocked(api.post).mockRejectedValue(
      new Error(
        'Ese contenedor de GTM ya está conectado como la propiedad "sitio-web", no hace falta vincularlo de nuevo.'
      )
    );
    const user = userEvent.setup();
    renderWithQueryClient(<OnboardingWizard />);

    await user.click(screen.getByRole('button', { name: 'Configurar propiedad nueva' }));
    await user.click(screen.getByRole('combobox', { name: /Cuenta de GTM/ }));
    await user.click(await screen.findByRole('option', { name: 'Cuenta principal' }));
    await user.click(screen.getByRole('combobox', { name: /Contenedor/ }));
    await user.click(await screen.findByRole('option', { name: 'Sitio web (GTM-ABC123)' }));
    await user.type(screen.getByLabelText('Alias de la propiedad'), 'otro-nombre');
    await user.type(screen.getByLabelText('Dominio'), 'https://otro-nombre.com');
    await user.click(screen.getByRole('button', { name: 'Conectar' }));

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        expect.stringContaining('ya está conectado como la propiedad "sitio-web"')
      )
    );
    // El popup se queda abierto — así puede elegir otro contenedor sin perder lo que ya había elegido.
    await screen.findByText('Conectar propiedad');
  });

  it('bug real: si el backend reconecta con OTRO alias (mismo contenedor de GTM que una propiedad ya existente), el toast avisa con el alias real, no con el que se tipeó', async () => {
    mockRole('owner');
    mockConnection(true, (path) => {
      if (path === '/gtm-onboarding/accounts') return [{ accountId: 'acc-1', name: 'Cuenta principal' }];
      if (path.includes('/containers')) return [{ containerId: 'cont-1', name: 'Sitio web', publicId: 'GTM-ABC123' }];
      return undefined;
    });
    // El backend reconoce esto como reconexión de "sitio-web-viejo" (mismo
    // contenedor) e ignora el alias tipeado — ver onboarding-routes.ts.
    vi.mocked(api.post).mockResolvedValue({ alias: 'sitio-web-viejo' });
    const user = userEvent.setup();
    renderWithQueryClient(<OnboardingWizard />);

    await user.click(screen.getByRole('button', { name: 'Configurar propiedad nueva' }));
    await user.click(screen.getByRole('combobox', { name: /Cuenta de GTM/ }));
    await user.click(await screen.findByRole('option', { name: 'Cuenta principal' }));
    await user.click(screen.getByRole('combobox', { name: /Contenedor/ }));
    await user.click(await screen.findByRole('option', { name: 'Sitio web (GTM-ABC123)' }));
    await user.type(screen.getByLabelText('Alias de la propiedad'), 'nombre-nuevo-que-tipeo');
    await user.type(screen.getByLabelText('Dominio'), 'sitio-web.com');
    await user.click(screen.getByRole('button', { name: 'Conectar' }));

    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith(expect.stringContaining('Ya estaba registrado como "sitio-web-viejo"'))
    );
  });

  it('al crear un contenedor nuevo, primero lo crea y usa el containerId devuelto para registrar la propiedad', async () => {
    mockRole('owner');
    mockConnection(true, (path) => {
      if (path === '/gtm-onboarding/accounts') return [{ accountId: 'acc-1', name: 'Cuenta principal' }];
      if (path.includes('/containers')) return [];
      return undefined;
    });
    vi.mocked(api.post).mockImplementation(async (path: string) => {
      if (path === '/gtm-containers') return { containerId: 'cont-nuevo', publicId: 'GTM-NEW999' };
      if (path === '/gtm-onboarding/setup') return { alias: 'landing-promo' };
      return {};
    });
    const user = userEvent.setup();
    renderWithQueryClient(<OnboardingWizard />);

    await user.click(screen.getByRole('button', { name: 'Configurar propiedad nueva' }));
    await user.click(screen.getByRole('combobox', { name: /Cuenta de GTM/ }));
    await user.click(await screen.findByRole('option', { name: 'Cuenta principal' }));

    await user.click(screen.getByRole('combobox', { name: /Contenedor/ }));
    await user.click(await screen.findByRole('option', { name: '+ Crear contenedor nuevo' }));

    await user.type(screen.getByLabelText('Nombre del contenedor nuevo'), 'Landing promo');
    await user.type(screen.getByLabelText('Alias de la propiedad'), 'landing-promo');
    await user.type(screen.getByLabelText('Dominio'), 'landing-promo.com');
    await user.click(screen.getByRole('button', { name: 'Conectar' }));

    await waitFor(() =>
      expect(api.post).toHaveBeenCalledWith('/gtm-containers', {
        accountId: 'acc-1',
        name: 'Landing promo',
        usageContext: ['web'],
      })
    );
    await waitFor(() =>
      expect(api.post).toHaveBeenCalledWith('/gtm-onboarding/setup', {
        alias: 'landing-promo',
        accountId: 'acc-1',
        containerId: 'cont-nuevo',
        baseUrl: 'https://landing-promo.com/',
      })
    );
  });

  it('si la URL trae ?googleOrgConnection=1 (volviendo de Google), reclama la conexión para la organización activa y limpia el query param sin abrir el popup solo', async () => {
    mockRole('owner');
    claimParam = '1';
    mockConnection(true);
    vi.mocked(api.post).mockResolvedValue({ organizationId: 'org-1', accountId: 'acc-1', connectedByUserId: 'user-1' });
    renderWithQueryClient(
      <>
        {/* El claim vive en GoogleConnectionClaimer (montado una sola vez en
            ConnectionPanel); el wizard se renderiza junto solo para verificar
            que no se abre popup solo. */}
        <GoogleConnectionClaimer />
        <OnboardingWizard />
      </>
    );

    await waitFor(() => expect(api.post).toHaveBeenCalledWith('/organizations/active/google-connection'));
    await waitFor(() => expect(routerReplace).toHaveBeenCalledWith('/settings'));
    await waitFor(() => expect(toast.success).toHaveBeenCalled());
    expect(screen.queryByLabelText('Cuenta de GTM')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Configurar propiedad nueva' })).toBeInTheDocument();
  });

  it('si el reclamo de la conexión falla (ej. la cuenta elegida no tiene el scope), avisa con toast pero igual limpia el query param', async () => {
    mockRole('owner');
    claimParam = '1';
    mockConnection(false);
    vi.mocked(api.post).mockRejectedValue(
      new Error('La cuenta conectada no tiene permiso para administrar usuarios de Tag Manager.')
    );
    renderWithQueryClient(
      <>
        <GoogleConnectionClaimer />
        <OnboardingWizard />
      </>
    );

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(expect.stringContaining('no tiene permiso para administrar usuarios'))
    );
    await waitFor(() => expect(routerReplace).toHaveBeenCalledWith('/settings'));
  });

  describe('en Sandbox', () => {
    afterEach(() => setDemoMode(false));

    it('con variant="dashed", el trigger queda deshabilitado y nunca conecta con Google', async () => {
      setDemoMode(true);
      mockRole('admin');
      mockConnection(false);
      const user = userEvent.setup();
      renderWithQueryClient(<OnboardingWizard />);

      const trigger = await screen.findByRole('button', { name: 'Configurar propiedad nueva' });
      expect(trigger).toBeDisabled();
      expect(trigger).toHaveAttribute('title', 'No disponible en el modo demo');
      await user.click(trigger);
      expect(authClient.linkSocial).not.toHaveBeenCalled();
    });

    it('con variant="cta" sin conexión de Google, el trigger queda deshabilitado en vez de mandar directo a Google', async () => {
      setDemoMode(true);
      mockRole('owner');
      mockConnection(false);
      const user = userEvent.setup();
      renderWithQueryClient(<OnboardingWizard variant="cta" />);

      const trigger = await screen.findByRole('button', { name: 'Conectar' });
      expect(trigger).toBeDisabled();
      await user.click(trigger);
      expect(authClient.linkSocial).not.toHaveBeenCalled();
    });

    it('con variant="icon" y organización ya conectada, el trigger queda deshabilitado y no abre el popup', async () => {
      setDemoMode(true);
      mockRole('admin');
      mockConnection(true);
      const user = userEvent.setup();
      renderWithQueryClient(<OnboardingWizard variant="icon" />);

      const trigger = await screen.findByRole('button', { name: 'Configurar otra propiedad' });
      expect(trigger).toBeDisabled();
      await user.click(trigger);
      expect(screen.queryByText('Conectar propiedad')).not.toBeInTheDocument();
    });

    it('no llama a /organizations/active/google-connection/dependent-properties mientras el sandbox está activo', async () => {
      setDemoMode(true);
      mockRole('owner');
      mockConnection(true);
      renderWithQueryClient(<OnboardingWizard />);

      await screen.findByRole('button', { name: 'Configurar propiedad nueva' });
      expect(api.get).not.toHaveBeenCalledWith('/organizations/active/google-connection/dependent-properties');
    });

    it('bug real: si la URL ya trae ?googleOrgConnection=1 (volviendo con el botón atrás de un login real anterior), no llama a reclamar la conexión ni tira el toast de error', async () => {
      setDemoMode(true);
      claimParam = '1';
      mockRole('owner');
      mockConnection(false);
      renderWithQueryClient(<OnboardingWizard />);

      await screen.findByRole('button', { name: 'Configurar propiedad nueva' });
      expect(api.post).not.toHaveBeenCalledWith('/organizations/active/google-connection');
      expect(toast.error).not.toHaveBeenCalled();
      expect(routerReplace).not.toHaveBeenCalled();
    });
  });
});
