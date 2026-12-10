/**
 * Panel de pendientes (REQUIREMENTS.md "③") — solo tags/eventos en la
 * tabla principal (las piezas nunca pasan QA
 * por sí solas), click en la fila abre el modal tipo GTM → evidencia →
 * DebugView, y el FAB "Validar" dispara el bucle de QA (gate de rol
 * server-side, esto prueba que la UI no lo ofrezca sin editor+).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithQueryClient } from '../test-utils';
import { PendingPanel } from './pending-panel';
import { api } from '../lib/api-client';
import type { GtmProperty, PendingItem, PropertyRole, QaResult, WorkspaceDiff } from '../lib/types';

vi.mock('../lib/api-client', () => ({ api: { get: vi.fn(), post: vi.fn(), put: vi.fn() } }));
// `?properties=` mockeable por test — por default vacío (1 sola propiedad activa).
let activePropertiesParam = '';
vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(activePropertiesParam ? { properties: activePropertiesParam } : {}),
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  usePathname: () => '/pending',
}));

const EMPTY_DIFF: WorkspaceDiff = {
  live: { tags: [], triggers: [], variables: [] },
  workspace: { tags: [], triggers: [], variables: [] },
  delta: undefined,
  customHtmlDiffs: [],
  pauseReasons: {},
};

function property(alias: string): GtmProperty {
  return {
    alias,
    accountId: 'a',
    containerId: 'c',
    credentialsRef: 'r',
    activeWorkspaceId: 'ws1',
    qaEnvironmentId: null,
    organizationId: null,
    containerPublicId: null,
    baseUrl: null,
    description: null,
    taggingStyles: ['sdk'],
  };
}

function pendingItem(id: string, overrides: Partial<PendingItem> = {}): PendingItem {
  return {
    id,
    workspaceId: 'ws1',
    entityType: 'tag',
    entityId: `entity-${id}`,
    entityName: `[Agent] item ${id}`,
    requestedAt: new Date().toISOString(),
    qaStatus: 'pending',
    qaSpec: null,
    lastQaResult: null,
    ...overrides,
  };
}

interface MockOverrides {
  properties?: GtmProperty[];
  items?: PendingItem[];
  role?: PropertyRole | null;
  diff?: WorkspaceDiff;
  qaResults?: Record<string, QaResult>;
}

function setupApiMocks(overrides: MockOverrides = {}) {
  vi.mocked(api.get).mockImplementation(async (path: string) => {
    if (path === '/properties') return overrides.properties ?? [property('sitio-web')];
    if (path.includes('/workspaces')) return [{ workspaceId: 'ws1', name: 'Default Workspace' }];
    if (path.includes('/qa-result')) {
      const id = path.split('/')[2];
      return overrides.qaResults?.[id] ?? { itemId: id, entityName: '', qaStatus: 'pending', lastQaResult: null, rejectedAt: null, rejectedNote: null, qaSpec: null };
    }
    if (path.includes('/pending-items')) return overrides.items ?? [];
    if (path.includes('/diff')) return overrides.diff ?? EMPTY_DIFF;
    if (path.includes('/my-role')) return { role: overrides.role ?? 'editor' };
    return [];
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  activePropertiesParam = '';
});

describe('PendingPanel', () => {
  it('sin propiedad conectada, muestra el estado vacío', async () => {
    setupApiMocks({ properties: [] });
    renderWithQueryClient(<PendingPanel />);
    await screen.findByText('Conecta una propiedad de GTM para ver su workspace.');
  });

  it('sin items pendientes, muestra el estado vacío', async () => {
    setupApiMocks({ items: [] });
    renderWithQueryClient(<PendingPanel />);
    await screen.findByText('No hay nada pendiente en este workspace.');
  });

  it('la tabla solo lista tags — triggers/variables sueltos (huérfanos) no aparecen', async () => {
    setupApiMocks({
      items: [
        pendingItem('1', { entityType: 'tag', entityId: 'tag-1', entityName: '[Agent] GA4 - generate_lead', qaStatus: 'approved' }),
        pendingItem('2', { entityType: 'trigger', entityId: 'trig-orphan', entityName: 'Click huérfano', qaStatus: 'pending' }),
        pendingItem('3', { entityType: 'variable', entityId: 'var-orphan', entityName: 'dlv - variable huérfana', qaStatus: 'in_review' }),
      ],
      diff: {
        ...EMPTY_DIFF,
        workspace: {
          tags: [{ entityType: 'tag', entityId: 'tag-1', name: '[Agent] GA4 - generate_lead', raw: {} }],
          triggers: [{ entityType: 'trigger', entityId: 'trig-orphan', name: 'Click huérfano', raw: {} }],
          variables: [{ entityType: 'variable', entityId: 'var-orphan', name: 'dlv - variable huérfana', raw: {} }],
        },
      },
    });
    renderWithQueryClient(<PendingPanel />);

    await screen.findByText('[Agent] GA4 - generate_lead');
    expect(screen.queryByText('Click huérfano')).not.toBeInTheDocument();
    expect(screen.queryByText('dlv - variable huérfana')).not.toBeInTheDocument();
    expect(screen.queryByText('Sin tag asociado')).not.toBeInTheDocument();
  });

  it('sin rol editor+, el FAB "Validar" queda deshabilitado', async () => {
    setupApiMocks({ items: [pendingItem('1')], role: 'viewer' });
    renderWithQueryClient(<PendingPanel />);

    await screen.findByText('[Agent] item 1');
    const button = screen.getByRole('button', { name: /Validar/ });
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute('title', 'Necesitas ser editor, aprobador o administrador de esta propiedad.');
  });

  it('con rol editor+, el FAB corre QA sobre todo lo elegible cuando no hay selección', async () => {
    setupApiMocks({ items: [pendingItem('1')], role: 'editor' });
    vi.mocked(api.post).mockResolvedValue({ containerVersionId: 'v-1', queued: 1 });
    const user = userEvent.setup();
    renderWithQueryClient(<PendingPanel />);

    await screen.findByText('[Agent] item 1');
    await user.click(screen.getByRole('button', { name: /Validar/ }));
    await user.click(screen.getByRole('button', { name: 'Confirmar' }));

    await waitFor(() =>
      expect(api.post).toHaveBeenCalledWith('/properties/sitio-web/pending-items/run-qa', { workspaceId: 'ws1' })
    );
  });

  it('con un item seleccionado, el FAB corre QA solo sobre ese item (itemIds)', async () => {
    setupApiMocks({
      items: [pendingItem('1', { entityName: '[Agent] item 1' }), pendingItem('2', { entityName: '[Agent] item 2' })],
      role: 'editor',
    });
    vi.mocked(api.post).mockResolvedValue({ containerVersionId: 'v-1', queued: 1 });
    const user = userEvent.setup();
    renderWithQueryClient(<PendingPanel />);

    await screen.findByText('[Agent] item 1');
    await user.click(screen.getByRole('checkbox', { name: 'Seleccionar [Agent] item 1' }));
    await user.click(screen.getByRole('button', { name: /Validar/ }));
    await user.click(screen.getByRole('button', { name: 'Confirmar' }));

    await waitFor(() =>
      expect(api.post).toHaveBeenCalledWith('/properties/sitio-web/pending-items/run-qa', { workspaceId: 'ws1', itemIds: ['1'] })
    );
  });

  it('click en una fila abre el modal del tag con parámetros, variables y trigger; "Ver evidencia" conserva todo el dato', async () => {
    setupApiMocks({
      items: [pendingItem('1', { entityType: 'tag', entityId: 'tag-1', entityName: 'GA4 - purchase', qaStatus: 'approved' })],
      diff: {
        ...EMPTY_DIFF,
        workspace: {
          tags: [
            {
              entityType: 'tag',
              entityId: 'tag-1',
              name: 'GA4 - purchase',
              raw: {
                type: 'gaawe',
                firingTriggerId: ['trig-1'],
                parameter: [{ key: 'currency', value: '{{dlv - moneda}}' }],
              },
            },
          ],
          triggers: [{ entityType: 'trigger', entityId: 'trig-1', name: 'Click botón "Comprar"', raw: { type: 'CLICK' } }],
          variables: [{ entityType: 'variable', entityId: 'var-1', name: 'dlv - moneda', raw: { type: 'v' } }],
        },
      },
      qaResults: {
        '1': {
          itemId: '1',
          entityName: 'GA4 - purchase',
          qaStatus: 'approved',
          rejectedAt: null,
          rejectedNote: null,
          lastQaResult: { passed: true, expectedEvent: 'purchase', observedDataLayer: [{ event: 'purchase', value: 149.99 }] },
          qaSpec: { baseUrl: 'https://ejemplo.com/checkout', interactions: [{ type: 'click', selector: '#comprar' }], expectedEvent: 'purchase' },
        },
      },
    });
    const user = userEvent.setup();
    renderWithQueryClient(<PendingPanel />);

    await screen.findByText('GA4 - purchase');
    await user.click(screen.getByTestId('entity-row-tag-1'));

    // Modal del tag: parámetros (con la variable resaltada dentro del valor, sin repetirla aparte) + trigger.
    expect(await screen.findByText('currency')).toBeInTheDocument();
    expect(screen.getByText('{{dlv - moneda}}')).toBeInTheDocument();
    expect(screen.getByText('Click botón "Comprar"')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /Ver evidencia/ }));

    expect(await screen.findByText('purchase')).toBeInTheDocument();
    expect(screen.getByText('149.99')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /Ver línea de tiempo/ }));

    expect(await screen.findByText(/Clic en #comprar/)).toBeInTheDocument();
    expect(screen.getByText('El evento llegó')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Volver' }));
    expect(await screen.findByText('purchase')).toBeInTheDocument();
  });

  it('un tag de Custom HTML muestra el código fuente en vez de parámetros', async () => {
    setupApiMocks({
      items: [pendingItem('1', { entityType: 'tag', entityId: 'tag-html', entityName: 'Custom HTML - pixel', qaStatus: 'pending' })],
      diff: {
        ...EMPTY_DIFF,
        workspace: {
          tags: [
            {
              entityType: 'tag',
              entityId: 'tag-html',
              name: 'Custom HTML - pixel',
              raw: { type: 'html', parameter: [{ key: 'html', value: '<script>track();</script>' }] },
            },
          ],
          triggers: [],
          variables: [],
        },
      },
    });
    const user = userEvent.setup();
    renderWithQueryClient(<PendingPanel />);

    await screen.findByText('Custom HTML - pixel');
    await user.click(screen.getByTestId('entity-row-tag-html'));

    expect(await screen.findByText('Código fuente')).toBeInTheDocument();
    expect(screen.getByText('<script>track();</script>')).toBeInTheDocument();
  });

  it('con "Todos" seleccionado, fusiona items de las 2 propiedades activas en una sola tabla, cada fila con su propiedad — y oculta el FAB "Validar" (solo lectura)', async () => {
    activePropertiesParam = 'sitio-web,tienda-2';
    const diffA: WorkspaceDiff = {
      ...EMPTY_DIFF,
      workspace: { tags: [{ entityType: 'tag', entityId: 'tag-a', name: 'GA4 - tag_a', raw: {} }], triggers: [], variables: [] },
    };
    const diffB: WorkspaceDiff = {
      ...EMPTY_DIFF,
      workspace: { tags: [{ entityType: 'tag', entityId: 'tag-b', name: 'GA4 - tag_b', raw: {} }], triggers: [], variables: [] },
    };
    vi.mocked(api.get).mockImplementation(async (path: string) => {
      if (path === '/properties') return [property('sitio-web'), property('tienda-2')];
      if (path.includes('/workspaces')) return [{ workspaceId: 'ws1', name: 'Default Workspace' }];
      if (path.startsWith('/properties/sitio-web/diff')) return diffA;
      if (path.startsWith('/properties/tienda-2/diff')) return diffB;
      if (path.startsWith('/properties/sitio-web/pending-items')) return [pendingItem('a', { entityId: 'tag-a', entityName: 'GA4 - tag_a' })];
      if (path.startsWith('/properties/tienda-2/pending-items')) return [pendingItem('b', { entityId: 'tag-b', entityName: 'GA4 - tag_b' })];
      if (path.includes('/my-role')) return { role: 'editor' };
      return [];
    });
    const user = userEvent.setup();
    renderWithQueryClient(<PendingPanel />);

    await screen.findByText('GA4 - tag_a');
    expect(screen.queryByText('GA4 - tag_b')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Validar/ })).toBeInTheDocument();

    await user.click(screen.getByRole('combobox', { name: 'Propiedad' }));
    await user.click(await screen.findByRole('option', { name: 'Todos' }));

    expect(await screen.findByText('GA4 - tag_b')).toBeInTheDocument();
    expect(screen.getByText('GA4 - tag_a')).toBeInTheDocument();
    expect(screen.getByText('sitio-web')).toBeInTheDocument();
    expect(screen.getByText('tienda-2')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Validar/ })).not.toBeInTheDocument();
  });
});
