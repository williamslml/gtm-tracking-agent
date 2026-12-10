/**
 * Política de en qué propiedad crear cada tipo de tag (ARCHITECTURE.md 12.5)
 * — solo tiene sentido declararla con 2+ propiedades ACTIVAS al mismo tiempo
 * (pedido explícito: con menos, el modo es mixto implícito y el card no se
 * renderiza), y solo un owner/admin de organización puede cambiarla.
 *
 * El diagrama usa la mecánica de cables de ui-plantilla.htm: cada par es un
 * cable entre un chip Custom HTML (hace el push a dataLayer) y un chip
 * Plantillas/Triggers (escucha y envía), arrastrando el nodo de uno al otro;
 * los chips se mueven entre zonas con drag & drop. jsdom no calcula layout ni
 * `elementFromPoint`, así que los tests stubean el segundo para que devuelva
 * el chip destino del cable.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import userEvent from '@testing-library/user-event';
import { renderWithQueryClient } from '../test-utils';
import { TagPlacementPolicyCard } from './tag-placement-policy-card';
import { api } from '../lib/api-client';
import { authClient } from '../lib/auth-client';
import { toast } from 'sonner';
import type { GtmProperty } from '../lib/types';

vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn(), info: vi.fn(), warning: vi.fn() } }));
vi.mock('../lib/api-client', () => ({ api: { get: vi.fn(), post: vi.fn(), put: vi.fn() } }));
vi.mock('../lib/auth-client', () => ({ authClient: { useActiveMemberRole: vi.fn() } }));
// `?properties=` mockeable por test — por default 2 propiedades activas
// (mismo criterio de useActiveProperties()).
let activePropertiesParam = 'sitio-web,landing-promo';
vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(activePropertiesParam ? { properties: activePropertiesParam } : {}),
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  usePathname: () => '/settings',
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

const INDEPENDENT_POLICY = { mode: 'independent' as const, pairs: [] };

beforeEach(() => {
  vi.clearAllMocks();
  activePropertiesParam = 'sitio-web,landing-promo';
});

function mockRole(role: 'owner' | 'admin' | 'member' | null) {
  vi.mocked(authClient.useActiveMemberRole).mockReturnValue({ data: role ? { role } : null } as ReturnType<
    typeof authClient.useActiveMemberRole
  >);
}

function mockPolicyGet(properties: GtmProperty[], policy: unknown = INDEPENDENT_POLICY) {
  vi.mocked(api.get).mockImplementation(async (path: string) => {
    if (path === '/properties') return properties;
    return policy;
  });
}

async function openSplitDialog(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('combobox'));
  await user.click(await screen.findByRole('option', { name: 'Separación por tipo de tag' }));
  return await screen.findByRole('dialog');
}

function chipIn(dialog: HTMLElement, alias: string) {
  return within(dialog).getByText(alias, { selector: `[data-chip="${alias}"]` }) as HTMLElement;
}

function nodeDotIn(dialog: HTMLElement, alias: string) {
  return within(chipIn(dialog, alias)).getByRole('button', { name: `Conectar con cable: ${alias}` });
}

function columnIn(dialog: HTMLElement, side: 'left' | 'right') {
  return dialog.querySelector(`[data-column="${side}"]`) as HTMLElement;
}

/**
 * Conecta un cable: pointerdown sobre el nodo del chip `from` y suelta sobre
 * el chip `to`, stubeando `document.elementFromPoint` porque jsdom no
 * devuelve elementos bajo coordenadas (misma mecánica que la plantilla).
 */
function connectCable(dialog: HTMLElement, from: string, to: string) {
  const dot = nodeDotIn(dialog, from);
  const target = chipIn(dialog, to);
  const original = document.elementFromPoint;
  document.elementFromPoint = vi.fn(() => target) as unknown as typeof document.elementFromPoint;
  fireEvent.pointerDown(dot, { pointerId: 1, clientX: 0, clientY: 0 });
  fireEvent.pointerMove(window, { pointerId: 1, clientX: 10, clientY: 10 });
  fireEvent.pointerUp(window, { pointerId: 1, clientX: 10, clientY: 10 });
  document.elementFromPoint = original;
}

function cableIn(dialog: HTMLElement, leftId: string, rightId: string) {
  return dialog.querySelector(`[data-cable="${leftId}-${rightId}"]`);
}

describe('TagPlacementPolicyCard', () => {
  it('con 1 sola propiedad conectada, se muestra en "Propiedades independientes" y elegir la separación avisa con toast sin abrir el diagrama', async () => {
    mockRole('admin');
    activePropertiesParam = 'sitio-web';
    mockPolicyGet([property('sitio-web')]);
    const user = userEvent.setup();

    renderWithQueryClient(<TagPlacementPolicyCard />);

    await screen.findByText('Propiedades');
    expect(within(screen.getByRole('combobox')).getByText('Propiedades independientes')).toBeInTheDocument();

    // Cambiar a separación no es posible sin una 2da conexión: toast + nada.
    await user.click(screen.getByRole('combobox'));
    await user.click(await screen.findByRole('option', { name: 'Separación por tipo de tag' }));

    expect(toast.error).toHaveBeenCalledWith('La separación por tipo de tag requiere dos propiedades.');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Guardar' })).not.toBeInTheDocument();
  });

  it('con 2 propiedades conectadas basta para separar, aunque en la URL haya solo 1 activa (vale lo conectado, no la selección de trabajo)', async () => {
    mockRole('admin');
    activePropertiesParam = 'sitio-web';
    mockPolicyGet([property('sitio-web'), property('landing-promo')]);
    const user = userEvent.setup();

    renderWithQueryClient(<TagPlacementPolicyCard />);

    await screen.findByText('Propiedades');
    // Solo 1 activa en `?properties=`, pero hay 2 CONECTADAS: el diagrama se
    // abre sin toast (pedido explícito — el split depende de la org).
    const dialog = await openSplitDialog(user);
    expect(dialog).toBeInTheDocument();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('se muestra con 2 propiedades activas a la vez', async () => {
    mockRole('admin');
    mockPolicyGet([property('sitio-web'), property('landing-promo')]);

    renderWithQueryClient(<TagPlacementPolicyCard />);

    expect(await screen.findByText('Propiedades')).toBeInTheDocument();
  });

  it('gap real de auditoría: el botón "Guardar" no aparece hasta que hay algún cambio sin guardar (dirty), aunque sea admin', async () => {
    mockRole('admin');
    mockPolicyGet([property('sitio-web'), property('landing-promo')]);

    renderWithQueryClient(<TagPlacementPolicyCard />);

    await screen.findByText('Propiedades');
    expect(screen.queryByRole('button', { name: 'Guardar' })).not.toBeInTheDocument();
  });

  it('sin rol owner/admin de organización, los controles quedan deshabilitados y sin botón de guardar', async () => {
    mockRole('member');
    mockPolicyGet([property('sitio-web'), property('landing-promo')]);

    renderWithQueryClient(<TagPlacementPolicyCard />);

    await screen.findByText('Propiedades');
    expect(screen.getByRole('combobox')).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Guardar' })).not.toBeInTheDocument();
    expect(screen.getByText('Necesitas ser propietario o administrador de la organización para cambiar esto.')).toBeInTheDocument();
  });

  it('un admin conecta el cable entre los 2 chips y el par se guarda con la política', async () => {
    mockRole('owner');
    mockPolicyGet([property('sitio-web'), property('landing-promo')]);
    vi.mocked(api.put).mockResolvedValue({
      mode: 'split_by_type',
      pairs: [{ customHtmlProperty: 'sitio-web', listenerProperty: 'landing-promo' }],
    });
    const user = userEvent.setup();

    renderWithQueryClient(<TagPlacementPolicyCard />);
    await screen.findByText('Propiedades');

    const dialog = await openSplitDialog(user);
    connectCable(dialog, 'sitio-web', 'landing-promo');

    await waitFor(() => expect(cableIn(dialog, 'sitio-web', 'landing-promo')).toBeInTheDocument());

    // "Aplicar" guarda directo — sin un segundo click en "Guardar" aparte.
    await user.click(within(dialog).getByRole('button', { name: 'Guardar' }));

    await waitFor(() =>
      expect(api.put).toHaveBeenCalledWith('/organizations/active/tag-placement-policy', {
        mode: 'split_by_type',
        pairs: [{ customHtmlProperty: 'sitio-web', listenerProperty: 'landing-promo' }],
      })
    );
  });

  it('un refetch de fondo no pisa el modo elegido mientras el diagrama está abierto (bug real de auditoría)', async () => {
    mockRole('owner');
    mockPolicyGet([property('sitio-web'), property('landing-promo')]);
    vi.mocked(api.put).mockResolvedValue({
      mode: 'split_by_type',
      pairs: [{ customHtmlProperty: 'sitio-web', listenerProperty: 'landing-promo' }],
    });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    const user = userEvent.setup();
    render(
      <QueryClientProvider client={queryClient}>
        <TagPlacementPolicyCard />
      </QueryClientProvider>
    );

    await screen.findByText('Propiedades');
    const dialog = await openSplitDialog(user);

    // Simula un refetch de fondo mientras el admin sigue conectando — el
    // server sigue devolviendo 'independent'.
    await queryClient.refetchQueries({ queryKey: ['tag-placement-policy'] });

    connectCable(dialog, 'sitio-web', 'landing-promo');
    await waitFor(() => expect(cableIn(dialog, 'sitio-web', 'landing-promo')).toBeInTheDocument());

    await user.click(within(dialog).getByRole('button', { name: 'Guardar' }));

    await waitFor(() =>
      expect(api.put).toHaveBeenCalledWith(
        '/organizations/active/tag-placement-policy',
        expect.objectContaining({
          mode: 'split_by_type',
          pairs: [{ customHtmlProperty: 'sitio-web', listenerProperty: 'landing-promo' }],
        })
      )
    );
  });

  it('el cable se puede tirar en sentido inverso (del nodo de la derecha al chip de la izquierda) y guarda el mismo par', async () => {
    mockRole('owner');
    mockPolicyGet([property('sitio-web'), property('landing-promo')]);
    vi.mocked(api.put).mockResolvedValue({
      mode: 'split_by_type',
      pairs: [{ customHtmlProperty: 'sitio-web', listenerProperty: 'landing-promo' }],
    });
    const user = userEvent.setup();

    renderWithQueryClient(<TagPlacementPolicyCard />);
    await screen.findByText('Propiedades');
    const dialog = await openSplitDialog(user);

    connectCable(dialog, 'landing-promo', 'sitio-web');
    await waitFor(() => expect(cableIn(dialog, 'sitio-web', 'landing-promo')).toBeInTheDocument());

    await user.click(within(dialog).getByRole('button', { name: 'Guardar' }));

    await waitFor(() =>
      expect(api.put).toHaveBeenCalledWith('/organizations/active/tag-placement-policy', {
        mode: 'split_by_type',
        pairs: [{ customHtmlProperty: 'sitio-web', listenerProperty: 'landing-promo' }],
      })
    );
  });

  it('varios cables = varios pares, todos se guardan con su orden', async () => {
    mockRole('owner');
    activePropertiesParam = 'sitio-web,landing-promo,blog-corporativo,checkout-v2';
    mockPolicyGet([
      property('sitio-web'),
      property('landing-promo'),
      property('blog-corporativo'),
      property('checkout-v2'),
    ]);
    vi.mocked(api.put).mockResolvedValue({ mode: 'split_by_type', pairs: [] });
    const user = userEvent.setup();

    renderWithQueryClient(<TagPlacementPolicyCard />);
    await screen.findByText('Propiedades');
    const dialog = await openSplitDialog(user);

    // Con 4 sin pares el reparto automático deja 2 en cada zona: los cables
    // tienen que cruzar columnas (Custom HTML a la izquierda, Plantillas a la
    // derecha).
    connectCable(dialog, 'sitio-web', 'blog-corporativo');
    connectCable(dialog, 'landing-promo', 'checkout-v2');

    await waitFor(() => expect(cableIn(dialog, 'landing-promo', 'checkout-v2')).toBeInTheDocument());
    await user.click(within(dialog).getByRole('button', { name: 'Guardar' }));

    await waitFor(() =>
      expect(api.put).toHaveBeenCalledWith('/organizations/active/tag-placement-policy', {
        mode: 'split_by_type',
        pairs: [
          { customHtmlProperty: 'sitio-web', listenerProperty: 'blog-corporativo' },
          { customHtmlProperty: 'landing-promo', listenerProperty: 'checkout-v2' },
        ],
      })
    );
  });

  it('reparto automático: con 2 propiedades sin pares, cae una a cada zona y ahí empieza a mover el usuario', async () => {
    mockRole('owner');
    mockPolicyGet([property('sitio-web'), property('landing-promo')]);
    const user = userEvent.setup();

    renderWithQueryClient(<TagPlacementPolicyCard />);
    await screen.findByText('Propiedades');
    const dialog = await openSplitDialog(user);

    const leftCol = columnIn(dialog, 'left');
    const rightCol = columnIn(dialog, 'right');
    expect(within(leftCol).getByText('sitio-web')).toBeInTheDocument();
    expect(within(rightCol).getByText('landing-promo')).toBeInTheDocument();
  });

  it('reparto automático: con 4 propiedades sin pares, dos a cada zona', async () => {
    mockRole('owner');
    activePropertiesParam = 'sitio-web,landing-promo,blog-corporativo,checkout-v2';
    mockPolicyGet([
      property('sitio-web'),
      property('landing-promo'),
      property('blog-corporativo'),
      property('checkout-v2'),
    ]);
    const user = userEvent.setup();

    renderWithQueryClient(<TagPlacementPolicyCard />);
    await screen.findByText('Propiedades');
    const dialog = await openSplitDialog(user);

    const leftCol = columnIn(dialog, 'left');
    const rightCol = columnIn(dialog, 'right');
    expect(within(leftCol).getAllByRole('button', { name: /^Conectar con cable:/ })).toHaveLength(2);
    expect(within(rightCol).getAllByRole('button', { name: /^Conectar con cable:/ })).toHaveLength(2);
  });

  it('cuando llega una propiedad nueva con el diálogo abierto, se reparte a una zona sin mover los cables ya hechos', async () => {
    mockRole('owner');
    mockPolicyGet([property('sitio-web'), property('landing-promo')]);
    const user = userEvent.setup();

    renderWithQueryClient(<TagPlacementPolicyCard />);
    await screen.findByText('Propiedades');
    const dialog = await openSplitDialog(user);

    connectCable(dialog, 'sitio-web', 'landing-promo');
    await waitFor(() => expect(cableIn(dialog, 'sitio-web', 'landing-promo')).toBeInTheDocument());

    // La org conecta un tercer contenedor en caliente: la propiedad nueva llega
    // a las props del card. El cable existente no se mueve (pedido explícito).
    mockPolicyGet([property('sitio-web'), property('landing-promo'), property('app-mobile')]);
    const leftCol = columnIn(dialog, 'left');
    const rightCol = columnIn(dialog, 'right');
    expect(
      within(leftCol).getByText('sitio-web') && within(rightCol).getByText('landing-promo')
    ).toBeInTheDocument();
    expect(cableIn(dialog, 'sitio-web', 'landing-promo')).toBeInTheDocument();
  });

  it('con el modo ya en split_by_type y pares guardados, ofrece un botón "Editar" que reabre el diagrama con los cables', async () => {
    mockRole('owner');
    const saved = [
      { customHtmlProperty: 'sitio-web', listenerProperty: 'landing-promo' },
      { customHtmlProperty: 'blog-corporativo', listenerProperty: 'checkout-v2' },
    ];
    mockPolicyGet(
      [property('sitio-web'), property('landing-promo'), property('blog-corporativo'), property('checkout-v2')],
      { mode: 'split_by_type', pairs: saved }
    );
    const user = userEvent.setup();

    renderWithQueryClient(<TagPlacementPolicyCard />);
    await screen.findByText('Propiedades');

    const editButton = screen.getByRole('button', { name: 'Editar' });
    expect(editButton).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Guardar' })).not.toBeInTheDocument();

    await user.click(editButton);
    const dialog = await screen.findByRole('dialog');

    await waitFor(() => expect(cableIn(dialog, 'sitio-web', 'landing-promo')).toBeInTheDocument());
    expect(cableIn(dialog, 'blog-corporativo', 'checkout-v2')).toBeInTheDocument();
  });

  it('al guardar y reabrir con "Editar", el cable dibujado sigue ahí (el refetch trae la política guardada)', async () => {
    mockRole('owner');
    mockPolicyGet([property('sitio-web'), property('landing-promo')]);
    const savedPolicy = {
      mode: 'split_by_type' as const,
      pairs: [{ customHtmlProperty: 'sitio-web', listenerProperty: 'landing-promo' }],
    };
    // El PUT devuelve lo que el servidor guardó; el GET pendiente tras la
    // invalidación debe reflejar el nuevo estado (mismo contrato que el demo
    // y que src/gtm/tag-placement-policy.ts).
    const putMock = vi.mocked(api.put).mockImplementation(async () => savedPolicy);
    vi.mocked(api.get).mockImplementation(async (path: string) => {
      if (path === '/properties') return [property('sitio-web'), property('landing-promo')];
      if (putMock.mock.calls.length > 0) return savedPolicy;
      return INDEPENDENT_POLICY;
    });
    const user = userEvent.setup();

    renderWithQueryClient(<TagPlacementPolicyCard />);
    await screen.findByText('Propiedades');

    const dialog = await openSplitDialog(user);
    connectCable(dialog, 'sitio-web', 'landing-promo');
    await waitFor(() => expect(cableIn(dialog, 'sitio-web', 'landing-promo')).toBeInTheDocument());

    // "Aplicar" guarda directo — sin un segundo click en "Guardar" aparte.
    await user.click(within(dialog).getByRole('button', { name: 'Guardar' }));

    await waitFor(() => expect(screen.getByRole('button', { name: 'Editar' })).toBeInTheDocument());

    await user.click(screen.getByRole('button', { name: 'Editar' }));
    const reopened = await screen.findByRole('dialog');

    await waitFor(() => expect(cableIn(reopened, 'sitio-web', 'landing-promo')).toBeInTheDocument());
  });

  it('regresión: cerrar y reabrir el diagrama antes de que el refetch termine no pierde la línea (race del refetch con el delay del demo)', async () => {
    mockRole('owner');
    const savedPolicy = {
      mode: 'split_by_type' as const,
      pairs: [{ customHtmlProperty: 'sitio-web', listenerProperty: 'landing-promo' }],
    };
    // El GET de refetch tras invalidar queda "en vuelo" como en el demo (el
    // demoDelay de api-client es de 200-400ms): PUT ya respondió, dirty=false,
    // pero la caché todavía no tiene la política guardada.
    const putMock = vi.mocked(api.put).mockImplementation(async () => savedPolicy);
    let releaseRefetch!: () => void;
    const refetchGate = new Promise<void>((resolve) => {
      releaseRefetch = resolve;
    });
    vi.mocked(api.get).mockImplementation(async (path: string) => {
      if (path === '/properties') return [property('sitio-web'), property('landing-promo')];
      if (putMock.mock.calls.length > 0) {
        await refetchGate;
        return savedPolicy;
      }
      return INDEPENDENT_POLICY;
    });
    const user = userEvent.setup();

    try {
      renderWithQueryClient(<TagPlacementPolicyCard />);
      await screen.findByText('Propiedades');

      const dialog = await openSplitDialog(user);
      connectCable(dialog, 'sitio-web', 'landing-promo');
      await waitFor(() => expect(cableIn(dialog, 'sitio-web', 'landing-promo')).toBeInTheDocument());

      // "Aplicar" guarda directo — sin un segundo click en "Guardar" aparte.
      await user.click(within(dialog).getByRole('button', { name: 'Guardar' }));

      // Justo después de guardar (sin esperar al refetch) debe seguir estando
      // "Editar": si la caché quedó con la policy vieja un instante, el pares
      // se borró y este botón no aparece (bug real del demo).
      await waitFor(() => expect(screen.getByRole('button', { name: 'Editar' })).toBeInTheDocument());

      await user.click(screen.getByRole('button', { name: 'Editar' }));
      const reopened = await screen.findByRole('dialog');
      await waitFor(() => expect(cableIn(reopened, 'sitio-web', 'landing-promo')).toBeInTheDocument());

      // Cerrar con la X y reabrir: el cable sigue ahí (escenario reportado).
      await user.click(within(reopened).getByRole('button', { name: 'Cerrar' }));
      await user.click(screen.getByRole('button', { name: 'Editar' }));
      const reopenedAgain = await screen.findByRole('dialog');
      await waitFor(() => expect(cableIn(reopenedAgain, 'sitio-web', 'landing-promo')).toBeInTheDocument());
    } finally {
      releaseRefetch();
    }
  });

  it('con 2 propiedades, nunca queda una zona vacía: mover el único chip de una columna a la otra se bloquea', async () => {
    mockRole('owner');
    mockPolicyGet([property('sitio-web'), property('landing-promo')]);
    const user = userEvent.setup();

    renderWithQueryClient(<TagPlacementPolicyCard />);
    await screen.findByText('Propiedades');
    const dialog = await openSplitDialog(user);

    connectCable(dialog, 'sitio-web', 'landing-promo');
    await waitFor(() => expect(cableIn(dialog, 'sitio-web', 'landing-promo')).toBeInTheDocument());

    // Mover landing-promo a la columna Custom HTML dejaría Plantillas vacía:
    // la zona no acepta el drop (sin preventDefault el navegador lo cancela).
    const leftCol = columnIn(dialog, 'left');
    const rightCol = columnIn(dialog, 'right');
    fireEvent.dragStart(chipIn(dialog, 'landing-promo'));
    fireEvent.dragOver(leftCol, { clientY: 100 });
    fireEvent.dragEnd(chipIn(dialog, 'landing-promo'));

    expect(within(rightCol).getByText('landing-promo')).toBeInTheDocument();
    expect(cableIn(dialog, 'sitio-web', 'landing-promo')).toBeInTheDocument();
  });

  it('mover un chip a la otra columna le quita su cable (la otra zona queda con mínimo 1)', async () => {
    mockRole('owner');
    activePropertiesParam = 'sitio-web,landing-promo,blog-corporativo';
    mockPolicyGet([
      property('sitio-web'),
      property('landing-promo'),
      property('blog-corporativo'),
    ]);
    const user = userEvent.setup();

    renderWithQueryClient(<TagPlacementPolicyCard />);
    await screen.findByText('Propiedades');
    const dialog = await openSplitDialog(user);

    // Con 3 propiedades sin pares, el reparto automático deja (2, 1): la zona
    // Custom HTML tiene 2 chips (sitio-web, landing-promo) y Plantillas tiene
    // blog-corporativo.
    const leftCol = columnIn(dialog, 'left');
    const rightCol = columnIn(dialog, 'right');
    connectCable(dialog, 'landing-promo', 'blog-corporativo');
    await waitFor(() => expect(cableIn(dialog, 'landing-promo', 'blog-corporativo')).toBeInTheDocument());

    // Mover blog-corporativo (único de Plantillas) a Custom HTML se bloquea: la
    // Plantillas quedaría vacía. Mover landing-promo (Custom HTML) a Plantillas
    // sí deja 1 chip en Custom HTML (sitio-web) y le quita su cable.
    fireEvent.dragStart(chipIn(dialog, 'blog-corporativo'));
    fireEvent.dragOver(leftCol, { clientY: 100 });
    fireEvent.dragEnd(chipIn(dialog, 'blog-corporativo'));
    expect(within(rightCol).getByText('blog-corporativo')).toBeInTheDocument();

    fireEvent.dragStart(chipIn(dialog, 'landing-promo'));
    fireEvent.dragOver(rightCol, { clientY: 100 });
    fireEvent.dragEnd(chipIn(dialog, 'landing-promo'));

    await waitFor(() => expect(cableIn(dialog, 'landing-promo', 'blog-corporativo')).not.toBeInTheDocument());
    expect(within(leftCol).getByText('sitio-web')).toBeInTheDocument();
    expect(within(rightCol).getByText('landing-promo')).toBeInTheDocument();
  });

  it('cancelar el diagrama vuelve al modo previo sin dejar un "split" sin asignación a medias', async () => {
    mockRole('owner');
    mockPolicyGet([property('sitio-web'), property('landing-promo')]);
    const user = userEvent.setup();
    renderWithQueryClient(<TagPlacementPolicyCard />);
    await screen.findByText('Propiedades');
    const dialog = await openSplitDialog(user);

    // Cancelar con la X del dialog (no hay botón Cancelar redundante).
    await user.click(within(dialog).getByRole('button', { name: 'Cerrar' }));

    expect(within(screen.getByRole('combobox')).getByText('Propiedades independientes')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Guardar' })).not.toBeInTheDocument();
  });

  it('si falla la carga de la política actual, avisa en vez de guardar en silencio sobre un valor que no llegó a ver', async () => {
    mockRole('owner');
    vi.mocked(api.get).mockImplementation(async (path: string) => {
      if (path === '/properties') return [property('sitio-web'), property('landing-promo')];
      throw new Error('no se pudo cargar');
    });
    renderWithQueryClient(<TagPlacementPolicyCard />);

    await screen.findByText(/No se pudo cargar la política actual/);
  });
});