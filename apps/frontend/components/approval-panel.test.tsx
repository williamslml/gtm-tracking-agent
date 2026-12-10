/**
 * El flujo más crítico del producto (REQUIREMENTS.md "④"): un click humano
 * dispara crear una versión real y publicarla — el gate de aprobación real
 * vive server-side (approvalRecordId, ver .claude/rules/security.md), esto
 * solo prueba que la UI no deja aprobar sin rol approver+ y que dispara las
 * dos llamadas en el orden correcto.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithQueryClient } from '../test-utils';
import { ApprovalPanel } from './approval-panel';
import { api } from '../lib/api-client';
import { setViewedAlias } from '../lib/approval-scope';
import type { GtmProperty, PropertyRole, WorkspaceDiff, Rejection, PendingItem } from '../lib/types';

vi.mock('../lib/api-client', () => ({ api: { get: vi.fn(), post: vi.fn(), put: vi.fn() } }));
// `?properties=` mockeable por test — por default vacío (1 sola propiedad
// activa, la primera de /properties, mismo fallback de useActiveProperties()).
let activePropertiesParam = '';
vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(activePropertiesParam ? { properties: activePropertiesParam } : {}),
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  usePathname: () => '/approval',
}));

function property(alias: string, activeWorkspaceId = 'ws1'): GtmProperty {
  return {
    alias,
    accountId: 'a',
    containerId: 'c',
    credentialsRef: 'r',
    activeWorkspaceId,
    qaEnvironmentId: null,
    organizationId: null,
    containerPublicId: null,
    baseUrl: null,
    description: null,
    taggingStyles: ['sdk'],
  };
}

const EMPTY_DIFF: WorkspaceDiff = {
  live: { tags: [], triggers: [], variables: [] },
  workspace: { tags: [], triggers: [], variables: [] },
  delta: undefined,
  customHtmlDiffs: [],
  pauseReasons: {},
};

const DIFF_WITH_NEW_TAG: WorkspaceDiff = {
  live: { tags: [], triggers: [], variables: [] },
  workspace: {
    tags: [{ entityType: 'tag', entityId: 'tag-1', name: '[Agent] GA4 - generate_lead', raw: {} }],
    triggers: [],
    variables: [],
  },
  delta: undefined,
  customHtmlDiffs: [],
  pauseReasons: {},
};

interface MockOverrides {
  properties?: GtmProperty[];
  diff?: WorkspaceDiff;
  pendingItems?: PendingItem[];
  role?: PropertyRole | null;
  rejections?: Rejection[];
}

function setupApiMocks(overrides: MockOverrides = {}) {
  const properties = overrides.properties ?? [property('sitio-web')];
  vi.mocked(api.get).mockImplementation(async (path: string) => {
    if (path === '/properties') return properties;
    if (path.includes('/workspaces')) return [{ workspaceId: 'ws1', name: 'Default Workspace' }];
    if (path.includes('/diff')) return overrides.diff ?? EMPTY_DIFF;
    if (path.includes('/pending-items')) return overrides.pendingItems ?? [];
    if (path.includes('/rejections')) return overrides.rejections ?? [];
    if (path.includes('/my-role')) return { role: overrides.role ?? 'approver' };
    return [];
  });
}

beforeEach(() => {
  setViewedAlias(null);
  vi.clearAllMocks();
  activePropertiesParam = '';
});

describe('ApprovalPanel', () => {
  it('sin cambios pendientes, muestra el estado vacío y el botón de aprobar deshabilitado', async () => {
    setupApiMocks({ diff: EMPTY_DIFF });
    renderWithQueryClient(<ApprovalPanel />);

    await screen.findByText('No hay cambios pendientes de publicar en este workspace.');
    // Sin cambios no hay acciones: el FAB "Acciones" no se renderiza (misma UI que Pendientes).
    expect(screen.queryByRole('button', { name: 'Acciones' })).not.toBeInTheDocument();
  });

  it('con rol viewer (sin approver+), el botón de aprobar queda deshabilitado aunque haya cambios', async () => {
    setupApiMocks({ diff: DIFF_WITH_NEW_TAG, role: 'viewer' });
    renderWithQueryClient(<ApprovalPanel />);

    await screen.findByText('[Agent] GA4 - generate_lead');
    const button = screen.getByRole('button', { name: 'Acciones' });
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute('title', 'Necesitas ser aprobador o administrador de esta propiedad.');
  });

  it('un tag legado (sin pending item) en Agregados muestra el estado real: "Agregado"', async () => {
    setupApiMocks({ diff: DIFF_WITH_NEW_TAG, role: 'approver' });
    renderWithQueryClient(<ApprovalPanel />);

    await screen.findByText('[Agent] GA4 - generate_lead');
    expect(screen.getByText('Agregado')).toBeInTheDocument();
    // El badge de estado reemplaza al de QA, no conviven.
    expect(screen.queryByText('Pendiente')).not.toBeInTheDocument();
    expect(screen.queryByText('Pausado')).not.toBeInTheDocument();
  });

  it('un tag con QA en curso (in_review) NO aparece en Agregados — eso vive solo en Pendientes', async () => {
    setupApiMocks({
      diff: DIFF_WITH_NEW_TAG,
      role: 'approver',
      pendingItems: [
        {
          id: 'pending-1',
          workspaceId: 'ws1',
          entityType: 'tag',
          entityId: 'tag-1',
          entityName: '[Agent] GA4 - generate_lead',
          requestedAt: '2026-01-01T00:00:00Z',
          qaStatus: 'in_review',
          qaSpec: {},
          lastQaResult: null,
        },
      ],
    });
    renderWithQueryClient(<ApprovalPanel />);

    // Aprobación es una cola de publicación: lo que sigue en QA no se muestra,
    // y el estado vacío es lo correcto (texto de cola, no de diff).
    await screen.findByText('No hay cambios pendientes de publicar en este workspace.');
    expect(screen.queryByText('[Agent] GA4 - generate_lead')).not.toBeInTheDocument();
    expect(screen.queryByText('Pausado')).not.toBeInTheDocument();
    expect(screen.queryByText('En revisión')).not.toBeInTheDocument();
    // AUDIT PROBE — sin nada visible tampoco hay acciones: no se renderiza el FAB.
    expect(screen.queryByRole('button', { name: 'Acciones' })).not.toBeInTheDocument();
  });

  it('un tag con QA aprobado sin rechazo humano SÍ aparece en Agregados', async () => {
    setupApiMocks({
      diff: DIFF_WITH_NEW_TAG,
      role: 'approver',
      pendingItems: [
        {
          id: 'pending-approved',
          workspaceId: 'ws1',
          entityType: 'tag',
          entityId: 'tag-1',
          entityName: '[Agent] GA4 - generate_lead',
          requestedAt: '2026-01-01T00:00:00Z',
          qaStatus: 'approved',
          qaSpec: {},
          lastQaResult: { reason: 'todo bien' },
        },
      ],
    });
    renderWithQueryClient(<ApprovalPanel />);

    await screen.findByText('[Agent] GA4 - generate_lead');
    expect(screen.getByText('Agregado')).toBeInTheDocument();
  });

  it('un tag aprobado pero rechazado por un humano no reaparece en Agregados (el rechazo manda hasta POST /renew)', async () => {
    setupApiMocks({
      diff: DIFF_WITH_NEW_TAG,
      role: 'approver',
      pendingItems: [
        {
          id: 'pending-rejected',
          workspaceId: 'ws1',
          entityType: 'tag',
          entityId: 'tag-1',
          entityName: '[Agent] GA4 - generate_lead',
          requestedAt: '2026-01-01T00:00:00Z',
          qaStatus: 'approved',
          qaSpec: {},
          lastQaResult: { reason: 'todo bien' },
          rejectedAt: '2026-01-02T00:00:00Z',
          rejectedNote: 'falta verificar moneda en producción',
        },
      ],
    });
    renderWithQueryClient(<ApprovalPanel />);

    await screen.findByText('No hay cambios pendientes de publicar en este workspace.');
    expect(screen.queryByText('[Agent] GA4 - generate_lead')).not.toBeInTheDocument();
  });

  it('un tag aprobado pero pausado a mano por un humano SÍ queda en la cola: badge "Pausado" (estado real de GTM, manda sobre "Agregado")', async () => {
    setupApiMocks({
      role: 'approver',
      diff: {
        live: { tags: [], triggers: [], variables: [] },
        workspace: {
          tags: [
            { entityType: 'tag', entityId: 'tag-1', name: '[Agent] GA4 - generate_lead', raw: { paused: true } },
          ],
          triggers: [],
          variables: [],
        },
        delta: undefined,
        customHtmlDiffs: [],
        pauseReasons: { 'tag-1': 'Lo pausó un humano en la UI de GTM, no tocar' },
      },
      pendingItems: [
        {
          id: 'pending-human-paused',
          workspaceId: 'ws1',
          entityType: 'tag',
          entityId: 'tag-1',
          entityName: '[Agent] GA4 - generate_lead',
          requestedAt: '2026-01-01T00:00:00Z',
          qaStatus: 'approved',
          qaSpec: {},
          lastQaResult: { reason: 'todo bien' },
        },
      ],
    });
    renderWithQueryClient(<ApprovalPanel />);

    // Aprobado → pasa el filtro de la cola. Pausado es un estado real de GTM
    // (se pidió por chat) → manda sobre el estado de bucket "Agregado".
    await screen.findByText('[Agent] GA4 - generate_lead');
    expect(screen.getByText('Pausado')).toBeInTheDocument();
    expect(screen.queryByText('Agregado')).not.toBeInTheDocument();
    expect(screen.queryByText('No hay cambios pendientes de publicar en este workspace.')).not.toBeInTheDocument();
  });

  it('el contador del chip "Agregados" refleja el set filtrado (nunca el diff crudo)', async () => {
    setupApiMocks({
      role: 'approver',
      diff: {
        live: { tags: [], triggers: [], variables: [] },
        workspace: {
          tags: [
            { entityType: 'tag', entityId: 'tag-pending', name: '[Agent] Tag pendiente', raw: {} },
            { entityType: 'tag', entityId: 'tag-approved', name: '[Agent] Tag aprobado', raw: {} },
          ],
          triggers: [],
          variables: [],
        },
        delta: undefined,
        customHtmlDiffs: [],
        pauseReasons: {},
      },
      pendingItems: [
        {
          id: 'p-pending',
          workspaceId: 'ws1',
          entityType: 'tag',
          entityId: 'tag-pending',
          entityName: 'Tag pendiente',
          requestedAt: '2026-01-01T00:00:00Z',
          qaStatus: 'pending',
          qaSpec: {},
          lastQaResult: null,
        },
      ],
    });
    renderWithQueryClient(<ApprovalPanel />);

    await screen.findByText('[Agent] Tag aprobado');
    expect(screen.queryByText('[Agent] Tag pendiente')).not.toBeInTheDocument();
    // 1 = el tag aprobado; nunca aparecen los 2 del diff crudo.
    const chip = screen.getByRole('button', { name: /Agregados/ });
    expect(chip).toHaveTextContent('1');
    expect(chip).not.toHaveTextContent('2');
  });

  it('con rol approver y cambios pendientes, aprobar crea la versión y publica en el mismo click', async () => {
    setupApiMocks({ diff: DIFF_WITH_NEW_TAG, role: 'approver' });
    vi.mocked(api.post).mockImplementation(async (path: string) => {
      if (path.includes('/versions')) return { containerVersionId: 'v-123' };
      if (path.includes('/publish')) return { published: true };
      return {};
    });
    const user = userEvent.setup();
    renderWithQueryClient(<ApprovalPanel />);

    await screen.findByText('[Agent] GA4 - generate_lead');
    const fab = screen.getByRole('button', { name: 'Acciones' });
    expect(fab).not.toBeDisabled();

    // El FAB abre el menú de acciones; ahí la opción "Publicar" abre
    // el popup de confirmación ("solo pasan los aprobados"): se ve qué se
    // publica y qué queda bloqueado, y el click final es "Publicar".
    await user.click(fab);
    await user.click(screen.getByRole('button', { name: 'Publicar' }));
    await screen.findByText('Confirmar publicación');
    await user.click(screen.getByRole('button', { name: 'Publicar' }));

    await waitFor(() =>
      expect(api.post).toHaveBeenCalledWith('/properties/sitio-web/publish', { containerVersionId: 'v-123' })
    );
    expect(api.post).toHaveBeenCalledWith('/properties/sitio-web/versions', { workspaceId: 'ws1' });
    // La versión se crea antes de publicar, nunca al revés.
    const versionsCallOrder = vi.mocked(api.post).mock.calls.findIndex(([path]) => path.includes('/versions'));
    const publishCallOrder = vi.mocked(api.post).mock.calls.findIndex(([path]) => path.includes('/publish'));
    expect(versionsCallOrder).toBeLessThan(publishCallOrder);
  });

  it('si publicar falla después de crear la versión, reintentar reutiliza la MISMA versión en vez de crear una huérfana (bug real de auditoría)', async () => {
    setupApiMocks({ diff: DIFF_WITH_NEW_TAG, role: 'approver' });
    let publishAttempts = 0;
    vi.mocked(api.post).mockImplementation(async (path: string) => {
      if (path.includes('/versions')) return { containerVersionId: 'v-123' };
      if (path.includes('/publish')) {
        publishAttempts += 1;
        if (publishAttempts === 1) throw new Error('ECONNRESET');
        return { published: true };
      }
      return {};
    });
    const user = userEvent.setup();
    renderWithQueryClient(<ApprovalPanel />);

    await screen.findByText('[Agent] GA4 - generate_lead');
    const fab = screen.getByRole('button', { name: 'Acciones' });

    await user.click(fab);
    await user.click(screen.getByRole('button', { name: 'Publicar' }));
    await screen.findByText('Confirmar publicación');
    const confirmButton = screen.getByRole('button', { name: 'Publicar' });
    // Primer intento: publicar falla (ECONNRESET) → el diálogo sigue abierto.
    await user.click(confirmButton);
    await waitFor(() => expect(publishAttempts).toBe(1));

    await user.click(confirmButton);
    await waitFor(() => expect(publishAttempts).toBe(2));

    // Las 2 llamadas a /publish reintentan la MISMA versión — nunca 2 versiones distintas.
    const publishCalls = vi.mocked(api.post).mock.calls.filter(([path]) => path.includes('/publish'));
    expect(publishCalls).toEqual([
      ['/properties/sitio-web/publish', { containerVersionId: 'v-123' }],
      ['/properties/sitio-web/publish', { containerVersionId: 'v-123' }],
    ]);
    const versionsCalls = vi.mocked(api.post).mock.calls.filter(([path]) => path.includes('/versions'));
    expect(versionsCalls).toHaveLength(1);
  });

  it('al marcar un checkbox, aprobar publica SOLO los seleccionados (itemIds en /versions)', async () => {
    setupApiMocks({
      role: 'approver',
      diff: {
        live: { tags: [], triggers: [], variables: [] },
        workspace: {
          tags: [
            { entityType: 'tag', entityId: 'tag-a', name: '[Agent] GA4 - evento_a', raw: {} },
            { entityType: 'tag', entityId: 'tag-b', name: '[Agent] GA4 - evento_b', raw: {} },
          ],
          triggers: [],
          variables: [],
        },
        delta: undefined,
        customHtmlDiffs: [],
        pauseReasons: {},
      },
      pendingItems: [
        {
          id: 'pending-a',
          workspaceId: 'ws1',
          entityType: 'tag',
          entityId: 'tag-a',
          entityName: '[Agent] GA4 - evento_a',
          requestedAt: '2026-01-01T00:00:00Z',
          qaStatus: 'approved',
          qaSpec: {},
          lastQaResult: { reason: 'ok' },
        },
        {
          id: 'pending-b',
          workspaceId: 'ws1',
          entityType: 'tag',
          entityId: 'tag-b',
          entityName: '[Agent] GA4 - evento_b',
          requestedAt: '2026-01-01T00:00:00Z',
          qaStatus: 'approved',
          qaSpec: {},
          lastQaResult: { reason: 'ok' },
        },
      ],
    });
    vi.mocked(api.post).mockImplementation(async (path: string) => {
      if (path.includes('/versions')) return { containerVersionId: 'v-123' };
      if (path.includes('/publish')) return { published: true };
      return {};
    });
    const user = userEvent.setup();
    renderWithQueryClient(<ApprovalPanel />);

    await screen.findByText('[Agent] GA4 - evento_a');
    await user.click(screen.getByRole('checkbox', { name: 'Seleccionar [Agent] GA4 - evento_a' }));

    const fab = screen.getByRole('button', { name: 'Acciones' });
    await user.click(fab);
    // El FAB refleja la selección viva en las 2 acciones.
    await user.click(screen.getByRole('button', { name: 'Publicar seleccionados (1)' }));
    await screen.findByText('Confirmar publicación');
    await user.click(screen.getByRole('button', { name: 'Publicar' }));

    await waitFor(() =>
      expect(api.post).toHaveBeenCalledWith('/properties/sitio-web/versions', { workspaceId: 'ws1', itemIds: ['pending-a'] })
    );
  });

  it('al marcar un checkbox, rechazar deja constancia SOLO de los seleccionados (itemIds en /reject)', async () => {
    setupApiMocks({
      role: 'approver',
      diff: {
        live: { tags: [], triggers: [], variables: [] },
        workspace: {
          tags: [
            { entityType: 'tag', entityId: 'tag-a', name: '[Agent] GA4 - evento_a', raw: {} },
            { entityType: 'tag', entityId: 'tag-b', name: '[Agent] GA4 - evento_b', raw: {} },
          ],
          triggers: [],
          variables: [],
        },
        delta: undefined,
        customHtmlDiffs: [],
        pauseReasons: {},
      },
      pendingItems: [
        {
          id: 'pending-a',
          workspaceId: 'ws1',
          entityType: 'tag',
          entityId: 'tag-a',
          entityName: '[Agent] GA4 - evento_a',
          requestedAt: '2026-01-01T00:00:00Z',
          qaStatus: 'approved',
          qaSpec: {},
          lastQaResult: { reason: 'ok' },
        },
        {
          id: 'pending-b',
          workspaceId: 'ws1',
          entityType: 'tag',
          entityId: 'tag-b',
          entityName: '[Agent] GA4 - evento_b',
          requestedAt: '2026-01-01T00:00:00Z',
          qaStatus: 'approved',
          qaSpec: {},
          lastQaResult: { reason: 'ok' },
        },
      ],
    });
    const user = userEvent.setup();
    renderWithQueryClient(<ApprovalPanel />);

    await screen.findByText('[Agent] GA4 - evento_a');
    await user.click(screen.getByRole('checkbox', { name: 'Seleccionar [Agent] GA4 - evento_a' }));

    const fab = screen.getByRole('button', { name: 'Acciones' });
    await user.click(fab);
    await user.click(screen.getByRole('button', { name: 'Rechazar seleccionados (1)' }));
    await user.click(screen.getByRole('button', { name: 'Confirmar' }));

    await waitFor(() =>
      expect(api.post).toHaveBeenCalledWith('/properties/sitio-web/reject', { workspaceId: 'ws1', itemIds: ['pending-a'] })
    );
  });

  it('sin selección, rechazar va al workspace completo (body sin itemIds, comportamiento de siempre)', async () => {
    setupApiMocks({ diff: DIFF_WITH_NEW_TAG, role: 'approver' });
    const user = userEvent.setup();
    renderWithQueryClient(<ApprovalPanel />);

    await screen.findByText('[Agent] GA4 - generate_lead');
    const fab = screen.getByRole('button', { name: 'Acciones' });
    await user.click(fab);
    await user.click(screen.getByRole('button', { name: 'Rechazar' }));
    await user.click(screen.getByRole('button', { name: 'Confirmar' }));

    await waitFor(() =>
      expect(api.post).toHaveBeenCalledWith('/properties/sitio-web/reject', { workspaceId: 'ws1' })
    );
  });

  it('muestra los ajustes pedidos anteriormente (rechazos)', async () => {
    setupApiMocks({
      diff: EMPTY_DIFF,
      rejections: [
        {
          id: 'r1',
          propertyAlias: 'sitio-web',
          workspaceId: 'ws1',
          rejectedBy: 'ana@ejemplo.com',
          rejectedAt: new Date('2026-01-01').toISOString(),
          note: 'falta el parámetro de moneda',
        },
      ],
    });
    renderWithQueryClient(<ApprovalPanel />);

    await screen.findByText('falta el parámetro de moneda');
    expect(screen.getByText(/por ana@ejemplo.com/)).toBeInTheDocument();
  });

  it('sin ninguna propiedad conectada, muestra el estado vacío en vez de reventar', async () => {
    setupApiMocks({ properties: [] });
    renderWithQueryClient(<ApprovalPanel />);

    await screen.findByText('Conecta una propiedad de GTM para ver su workspace.');
  });

  it('agrupa los triggers bajo su tag (firingTriggerId, visible en el modal de detalle) y deja en "Otros cambios en este lote" lo que ninguna cabecera referencia', async () => {
    setupApiMocks({
      role: 'approver',
      diff: {
        live: { tags: [], triggers: [], variables: [] },
        workspace: {
          tags: [
            {
              entityType: 'tag',
              entityId: 'tag-1',
              name: '[Agent] GA4 - generate_lead',
              raw: { type: 'gaawe', firingTriggerId: ['trig-1'] },
            },
          ],
          triggers: [
            { entityType: 'trigger', entityId: 'trig-1', name: 'Click botón "Comprar"', raw: {} },
            { entityType: 'trigger', entityId: 'trig-orphan', name: 'Click banner viejo', raw: {} },
          ],
          variables: [],
        },
        delta: undefined,
        customHtmlDiffs: [],
        pauseReasons: {},
      },
    });
    const user = userEvent.setup();
    renderWithQueryClient(<ApprovalPanel />);

    await screen.findByText('[Agent] GA4 - generate_lead');
    // El huérfano (ningún tag lo reclama) queda listado aparte — nunca se pierde de vista, es un cambio real a publicar.
    expect(screen.getByText('Ningún tag lo usa ahora mismo')).toBeInTheDocument();
    expect(screen.getByText('Click banner viejo')).toBeInTheDocument();
    // Todavía no abrió el modal — el trigger que SÍ dispara el tag no está visible hasta hacer click.
    expect(screen.queryByText('Click botón "Comprar"')).not.toBeInTheDocument();

    await user.click(screen.getByTestId('entity-row-tag-1'));
    // El trigger que dispara el tag (firingTriggerId) va DENTRO del modal de detalle.
    expect(await screen.findByText('Click botón "Comprar"')).toBeInTheDocument();
  });

  it('una variable referenciada por {{...}} en el tag se ve resaltada dentro del parámetro, en el modal de Modificados', async () => {
    setupApiMocks({
      role: 'approver',
      diff: {
        live: {
          tags: [
            {
              entityType: 'tag',
              entityId: 'tag-1',
              name: 'GA4 - generate_lead',
              raw: { parameter: [{ key: 'measurementId', value: 'G-OLD' }] },
            },
          ],
          triggers: [{ entityType: 'trigger', entityId: 'trig-1', name: 'Compra completada', raw: {} }],
          variables: [{ entityType: 'variable', entityId: 'var-1', name: 'dlv - monto_carrito', raw: { type: 'dlv' } }],
        },
        workspace: {
          tags: [
            {
              entityType: 'tag',
              entityId: 'tag-1',
              name: 'GA4 - generate_lead',
              raw: {
                parameter: [
                  { key: 'measurementId', value: 'G-NEW' },
                  { key: 'monto_carrito', value: '{{dlv - monto_carrito}}' },
                ],
              },
            },
          ],
          triggers: [{ entityType: 'trigger', entityId: 'trig-1', name: 'Compra completada', raw: {} }],
          variables: [
            {
              entityType: 'variable',
              entityId: 'var-1',
              name: 'dlv - monto_carrito',
              raw: { type: 'dlv', updated: true },
            },
          ],
        },
        delta: undefined,
        customHtmlDiffs: [],
        pauseReasons: {},
      },
    });
    const user = userEvent.setup();
    renderWithQueryClient(<ApprovalPanel />);

    await user.click(await screen.findByRole('button', { name: /Modificados/ }));
    expect(screen.queryByText('Sin tag asociado')).not.toBeInTheDocument();

    await user.click(screen.getByTestId('entity-row-tag-1'));
    expect(await screen.findByText('monto_carrito')).toBeInTheDocument();
    expect(screen.getByText('{{dlv - monto_carrito}}')).toBeInTheDocument();
  });

  it('una variable modificada cuyo tag NO cambió (mismo bucket) no se muestra en ningún lado — QA es por tag completo, su destino viaja con el tag', async () => {
    const unchangedTagRaw = {
      entityType: 'tag' as const,
      entityId: 'tag-unchanged',
      name: 'GA4 - purchase',
      raw: { parameter: [{ key: 'currency', value: '{{dlv - moneda}}' }] },
    };
    setupApiMocks({
      role: 'approver',
      diff: {
        live: {
          tags: [unchangedTagRaw],
          triggers: [],
          variables: [{ entityType: 'variable', entityId: 'var-1', name: 'dlv - moneda', raw: { type: 'v', value: 'USD' } }],
        },
        workspace: {
          // El tag es exactamente igual en ambos lados — no aparece en "modified".
          tags: [unchangedTagRaw],
          triggers: [],
          // Solo la variable cambió — cae en el bucket Modificados, pero su
          // dueño real (el tag de arriba) no está en ese mismo bucket.
          variables: [{ entityType: 'variable', entityId: 'var-1', name: 'dlv - moneda', raw: { type: 'v', value: 'EUR' } }],
        },
        delta: undefined,
        customHtmlDiffs: [],
        pauseReasons: {},
      },
    });
    renderWithQueryClient(<ApprovalPanel />);

    // Con dueño real (aunque ese tag no aparezca en esta pestaña), la
    // variable queda invisible — no hay "Modificados" para mostrar.
    await screen.findByText('No hay cambios pendientes de publicar en este workspace.');
    expect(screen.queryByText('dlv - moneda')).not.toBeInTheDocument();
  });

  it('una variable de un tag que SÍ cambió pero está pendiente de QA tampoco se muestra — nada de ese tag es "parcialmente" válido', async () => {
    setupApiMocks({
      role: 'approver',
      diff: {
        live: { tags: [], triggers: [], variables: [] },
        workspace: {
          // Tag nuevo (contexto completo) todavía sin aprobar en QA — el
          // filtro de la cola de Aprobación lo saca de "Agregados".
          tags: [
            {
              entityType: 'tag',
              entityId: 'tag-pending',
              name: 'GA4 - checkout',
              raw: { parameter: [{ key: 'currency', value: '{{dlv - moneda}}' }] },
            },
          ],
          triggers: [],
          variables: [{ entityType: 'variable', entityId: 'var-1', name: 'dlv - moneda', raw: { type: 'v' } }],
        },
        delta: undefined,
        customHtmlDiffs: [],
        pauseReasons: {},
      },
      pendingItems: [
        {
          id: 'pending-checkout',
          workspaceId: 'ws1',
          entityType: 'tag',
          entityId: 'tag-pending',
          entityName: 'GA4 - checkout',
          requestedAt: '2026-01-01T00:00:00Z',
          qaStatus: 'in_review',
          qaSpec: {},
          lastQaResult: null,
        },
      ],
    });
    renderWithQueryClient(<ApprovalPanel />);

    await screen.findByText('No hay cambios pendientes de publicar en este workspace.');
    expect(screen.queryByText('dlv - moneda')).not.toBeInTheDocument();
    expect(screen.queryByText('GA4 - checkout')).not.toBeInTheDocument();
  });

  it('sacar una variable de un tag puntual (sin borrarla) avisa "Se quitó del tag"', async () => {
    setupApiMocks({
      role: 'approver',
      diff: {
        live: {
          tags: [
            {
              entityType: 'tag',
              entityId: 'tag-checkout',
              name: 'GA4 - checkout',
              raw: { parameter: [{ key: 'currency', value: '{{dlv - moneda}}' }, { key: 'value', value: '10' }] },
            },
          ],
          triggers: [],
          variables: [{ entityType: 'variable', entityId: 'var-1', name: 'dlv - moneda', raw: { type: 'v' } }],
        },
        workspace: {
          // Mismo tag, mismo cambio real (value distinto) — pero ya no referencia la variable.
          tags: [
            {
              entityType: 'tag',
              entityId: 'tag-checkout',
              name: 'GA4 - checkout',
              raw: { parameter: [{ key: 'value', value: '20' }] },
            },
          ],
          triggers: [],
          variables: [{ entityType: 'variable', entityId: 'var-1', name: 'dlv - moneda', raw: { type: 'v' } }],
        },
        delta: undefined,
        customHtmlDiffs: [],
        pauseReasons: {},
      },
    });
    renderWithQueryClient(<ApprovalPanel />);

    await screen.findByText('GA4 - checkout');
    expect(await screen.findByText('dlv - moneda')).toBeInTheDocument();
    expect(screen.getByText('Se quitó del tag "GA4 - checkout"')).toBeInTheDocument();
    expect(screen.getByText('Otros cambios en este lote')).toBeInTheDocument();
  });

  it('sacar un trigger de un tag puntual (sin borrarlo) avisa "Se quitó del tag"', async () => {
    setupApiMocks({
      role: 'approver',
      diff: {
        live: {
          tags: [
            {
              entityType: 'tag',
              entityId: 'tag-checkout',
              name: 'GA4 - checkout',
              raw: { firingTriggerId: ['trig-1'], parameter: [{ key: 'value', value: '10' }] },
            },
          ],
          triggers: [{ entityType: 'trigger', entityId: 'trig-1', name: 'Click en pagar', raw: {} }],
          variables: [],
        },
        workspace: {
          tags: [
            {
              entityType: 'tag',
              entityId: 'tag-checkout',
              name: 'GA4 - checkout',
              raw: { firingTriggerId: [], parameter: [{ key: 'value', value: '20' }] },
            },
          ],
          triggers: [{ entityType: 'trigger', entityId: 'trig-1', name: 'Click en pagar', raw: {} }],
          variables: [],
        },
        delta: undefined,
        customHtmlDiffs: [],
        pauseReasons: {},
      },
    });
    renderWithQueryClient(<ApprovalPanel />);

    await screen.findByText('GA4 - checkout');
    expect(await screen.findByText('Click en pagar')).toBeInTheDocument();
    expect(screen.getByText('Se quitó del tag "GA4 - checkout"')).toBeInTheDocument();
  });

  it('en Eliminados, el badge es el estado real "Eliminado"', async () => {
    setupApiMocks({
      role: 'approver',
      diff: {
        live: {
          tags: [{ entityType: 'tag', entityId: 'tag-old', name: 'GA4 - old_event', raw: {} }],
          triggers: [],
          variables: [],
        },
        workspace: { tags: [], triggers: [], variables: [] },
        delta: undefined,
        customHtmlDiffs: [],
        pauseReasons: {},
      },
    });
    const user = userEvent.setup();
    renderWithQueryClient(<ApprovalPanel />);

    await user.click(await screen.findByRole('button', { name: /Eliminados/ }));
    await screen.findByText('GA4 - old_event');
    expect(screen.getByText('Eliminado')).toBeInTheDocument();
    expect(screen.queryByText('Agregado')).not.toBeInTheDocument();
    expect(screen.queryByText('Pausado')).not.toBeInTheDocument();
  });

  it('el chip "Todos" es el filtro por defecto y muestra los 3 buckets juntos — sin subtítulo, el badge de Estado de cada fila ya distingue el bucket', async () => {
    setupApiMocks({
      role: 'approver',
      diff: {
        live: {
          tags: [
            { entityType: 'tag', entityId: 'tag-old', name: 'GA4 - old_event', raw: {} },
            { entityType: 'tag', entityId: 'tag-mod', name: 'GA4 - mod_event', raw: { value: '1' } },
          ],
          triggers: [],
          variables: [],
        },
        workspace: {
          tags: [
            { entityType: 'tag', entityId: 'tag-new', name: 'GA4 - new_event', raw: {} },
            { entityType: 'tag', entityId: 'tag-mod', name: 'GA4 - mod_event', raw: { value: '2' } },
          ],
          triggers: [],
          variables: [],
        },
        delta: undefined,
        customHtmlDiffs: [],
        pauseReasons: {},
      },
    });
    renderWithQueryClient(<ApprovalPanel />);

    // Sin tocar ningún chip, ya se ven los 3 buckets a la vez, sin subtítulo —
    // el badge de Estado de cada fila (Agregado/Editado/Eliminado) alcanza.
    await screen.findByText('GA4 - new_event');
    expect(screen.getByText('GA4 - mod_event')).toBeInTheDocument();
    expect(screen.getByText('GA4 - old_event')).toBeInTheDocument();
    expect(screen.getByText('Agregado')).toBeInTheDocument();
    expect(screen.getByText('Modificado')).toBeInTheDocument();
    expect(screen.getByText('Eliminado')).toBeInTheDocument();
    // Las 3 filas viven en la MISMA tabla — nunca 3 tablas separadas apiladas.
    expect(screen.getAllByRole('table')).toHaveLength(1);
    const chip = screen.getByRole('button', { name: /Todos/ });
    expect(chip).toHaveTextContent('3');

    // Filtrar a un bucket puntual deja solo esas filas.
    await userEvent.setup().click(screen.getByRole('button', { name: /^Agregados/ }));
    expect(screen.queryByText('GA4 - old_event')).not.toBeInTheDocument();
    expect(screen.queryByText('GA4 - mod_event')).not.toBeInTheDocument();
  });

  it('un tag de Custom HTML es un tag más: aparece como fila normal en su bucket (Modificados), nunca en una pestaña propia', async () => {
    setupApiMocks({
      role: 'approver',
      diff: {
        live: { tags: [], triggers: [], variables: [] },
        workspace: {
          tags: [
            {
              entityType: 'tag',
              entityId: 'tag-html',
              name: 'Custom HTML - pixel',
              raw: { type: 'html', parameter: [{ key: 'html', value: '<script>new</script>' }], firingTriggerId: ['trig-html'] },
            },
          ],
          triggers: [{ entityType: 'trigger', entityId: 'trig-html', name: 'Todas las páginas', raw: {} }],
          variables: [],
        },
        delta: undefined,
        customHtmlDiffs: [{ tagId: 'tag-html', tagName: 'Custom HTML - pixel', changes: [{ value: '<script>new</script>', added: true }] }],
        pauseReasons: {},
      },
    });
    const user = userEvent.setup();
    renderWithQueryClient(<ApprovalPanel />);

    // Sin pestaña "HTML personalizado": el filtro solo tiene los 3 buckets de estado.
    expect(screen.queryByRole('button', { name: /HTML personalizado/ })).not.toBeInTheDocument();

    await screen.findByText('Custom HTML - pixel');
    expect(screen.getByText('Custom HTML')).toBeInTheDocument();
    expect(screen.getByText('Agregado')).toBeInTheDocument();
    expect(screen.queryByText('Código fuente')).not.toBeInTheDocument();

    // Click abre el mismo modal de detalle que cualquier otra fila de tag.
    await user.click(screen.getByTestId('entity-row-tag-html'));
    expect(await screen.findByText('Código fuente')).toBeInTheDocument();
    expect(screen.getByText('Todas las páginas')).toBeInTheDocument();
  });

  it('con "Todos" seleccionado, fusiona Agregados de las 2 propiedades activas en una sola tabla, cada fila con su propiedad — y oculta el FAB de publicar (solo lectura)', async () => {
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
      if (path.includes('/pending-items')) return [];
      if (path.includes('/rejections')) return [];
      if (path.includes('/my-role')) return { role: 'approver' };
      return [];
    });
    const user = userEvent.setup();
    renderWithQueryClient(<ApprovalPanel />);

    await screen.findByText('GA4 - tag_a');
    // Todavía en la propiedad primaria (sitio-web) — la otra no se ve.
    expect(screen.queryByText('GA4 - tag_b')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Acciones' })).toBeInTheDocument();

    await user.click(screen.getByRole('combobox', { name: 'Propiedad' }));
    await user.click(await screen.findByRole('option', { name: 'Todos' }));

    expect(await screen.findByText('GA4 - tag_b')).toBeInTheDocument();
    expect(screen.getByText('GA4 - tag_a')).toBeInTheDocument();
    expect(screen.getByText('sitio-web')).toBeInTheDocument();
    expect(screen.getByText('tienda-2')).toBeInTheDocument();
    // Solo lectura: sin FAB de publicar ni selector de workspace en "Todos".
    expect(screen.queryByRole('button', { name: 'Acciones' })).not.toBeInTheDocument();
  });

  it('el número del menú y la pantalla salen de la misma cuenta: lo que está en otra propiedad activa se avisa con un acceso a «Todas»', async () => {
    activePropertiesParam = 'sitio-web,tienda-2';
    const diffA: WorkspaceDiff = {
      ...EMPTY_DIFF,
      workspace: { tags: [{ entityType: 'tag', entityId: 'tag-a', name: 'GA4 - tag_a', raw: {} }], triggers: [], variables: [] },
    };
    const diffB: WorkspaceDiff = {
      ...EMPTY_DIFF,
      workspace: {
        tags: [
          { entityType: 'tag', entityId: 'tag-b', name: 'GA4 - tag_b', raw: {} },
          { entityType: 'tag', entityId: 'tag-c', name: 'GA4 - tag_c', raw: {} },
        ],
        triggers: [],
        variables: [],
      },
    };
    vi.mocked(api.get).mockImplementation(async (path: string) => {
      if (path === '/properties') return [property('sitio-web'), property('tienda-2')];
      if (path.includes('/workspaces')) return [{ workspaceId: 'ws1', name: 'Default Workspace' }];
      if (path.startsWith('/properties/sitio-web/diff')) return diffA;
      if (path.startsWith('/properties/tienda-2/diff')) return diffB;
      if (path.includes('/pending-items')) return [];
      if (path.includes('/rejections')) return [];
      if (path.includes('/my-role')) return { role: 'approver' };
      return [];
    });
    const user = userEvent.setup();
    renderWithQueryClient(<ApprovalPanel />);

    await screen.findByText('GA4 - tag_a');
    expect(
      await screen.findByText('Hay 2 cambios más listos para publicar en otras propiedades activas.')
    ).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Ver todas' }));
    expect(await screen.findByText('GA4 - tag_c')).toBeInTheDocument();
    expect(screen.queryByText(/listos para publicar en otra/)).not.toBeInTheDocument();
  });
});
