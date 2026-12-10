/**
 * El popup de confirmación de publicación: Aprobación ya filtró por QA antes
 * de mostrar nada (isReadyForApprovalQueue)
 * — acá no hay "bloqueados", una sola lista con el estado real de cada fila
 * (Agregado/Editado/Eliminado/Pausado). El pausado real lo hace el backend en
 * POST /versions; acá no se muta nada.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { PublishConfirmDialog } from './publish-confirm-dialog';
import type { WorkspaceDiff, PendingItem, GtmEntity } from '../lib/types';

function diffWith(
  workspace: Partial<WorkspaceDiff['workspace']>,
  live: Partial<WorkspaceDiff['live']> = {}
): WorkspaceDiff {
  return {
    live: { tags: [], triggers: [], variables: [], ...live },
    workspace: { tags: [], triggers: [], variables: [], ...workspace },
    delta: undefined,
    customHtmlDiffs: [],
    pauseReasons: {},
  };
}

const pending = (overrides: Partial<PendingItem> & { entityId: string }): PendingItem => ({
  id: `pending-${overrides.entityId}`,
  workspaceId: 'ws1',
  entityType: 'tag',
  entityName: `[Agent] ${overrides.entityId}`,
  requestedAt: '2026-01-01T00:00:00Z',
  qaStatus: 'pending',
  qaSpec: { expectedEvent: overrides.entityId },
  lastQaResult: null,
  ...overrides,
});

function renderDialog(diff: WorkspaceDiff, pendingItems: PendingItem[] = [], onConfirm = vi.fn()) {
  render(
    <PublishConfirmDialog
      open
      onOpenChange={() => undefined}
      diff={diff}
      pendingItems={pendingItems}
      onConfirm={onConfirm}
      isPending={false}
      isSuccess={false}
      reset={vi.fn()}
    />
  );
  return onConfirm;
}

describe('PublishConfirmDialog', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('con una selección, todo tag con cambios que no se marcó figura como "Pausado", tenga o no validación propia', async () => {
    render(
      <PublishConfirmDialog
        open
        onOpenChange={() => undefined}
        diff={diffWith({
          tags: [
            { entityType: 'tag', entityId: 'marcado', name: 'GA4 - marcado', raw: {} },
            { entityType: 'tag', entityId: 'sin-marcar', name: 'GA4 - sin marcar', raw: {} },
            { entityType: 'tag', entityId: 'legado', name: 'GA4 - legado', raw: {} },
          ],
        })}
        pendingItems={[
          pending({ entityId: 'marcado', qaStatus: 'approved' }),
          pending({ entityId: 'sin-marcar', qaStatus: 'approved' }),
        ]}
        selectedIds={['pending-marcado']}
        onConfirm={vi.fn()}
        isPending={false}
        isSuccess={false}
        reset={vi.fn()}
      />
    );

    expect((await screen.findByText('GA4 - sin marcar')).parentElement).toHaveTextContent('Pausado');
    expect(screen.getByText('GA4 - marcado').parentElement).toHaveTextContent('Agregado');
    expect(screen.getByText('GA4 - legado').parentElement).toHaveTextContent('Pausado');
  });

  it('un tag nuevo y aprobado aparece con el estado "Agregado"', async () => {
    renderDialog(diffWith({ tags: [{ entityType: 'tag', entityId: 'tag-nuevo', name: 'GA4 - purchase', raw: {} }] }), [
      pending({ entityId: 'tag-nuevo', qaStatus: 'approved' }),
    ]);

    expect(await screen.findByText('GA4 - purchase')).toBeInTheDocument();
    expect(screen.getByText('Agregado')).toBeInTheDocument();
  });

  it('un tag sin pending item (legado/adoptado) se publica como "Agregado" — nunca se pausa en silencio', async () => {
    renderDialog(diffWith({ tags: [{ entityType: 'tag', entityId: 'tag-legado', name: 'GA4 - pass', raw: {} }] }));

    expect(await screen.findByText('GA4 - pass')).toBeInTheDocument();
    expect(screen.getByText('Agregado')).toBeInTheDocument();
  });

  it('un tag modificado aparece con el estado "Editado"', async () => {
    const before: GtmEntity = { entityType: 'tag', entityId: 'tag-mod', name: 'GA4 - checkout', raw: { value: '10' } };
    const after: GtmEntity = { entityType: 'tag', entityId: 'tag-mod', name: 'GA4 - checkout', raw: { value: '20' } };
    renderDialog(diffWith({ tags: [after] }, { tags: [before] }));

    expect(await screen.findByText('GA4 - checkout')).toBeInTheDocument();
    expect(screen.getByText('Modificado')).toBeInTheDocument();
  });

  it('un tag eliminado aparece con el estado "Eliminado", sin pasar por el filtro de QA', async () => {
    renderDialog(diffWith({}, { tags: [{ entityType: 'tag', entityId: 'tag-old', name: 'GA4 - old_event', raw: {} }] }));

    expect(await screen.findByText('GA4 - old_event')).toBeInTheDocument();
    expect(screen.getByText('Eliminado')).toBeInTheDocument();
  });

  it('un tag pausado a mano muestra "Pausado" — manda sobre el estado del bucket, aunque haya QA aprobado', async () => {
    renderDialog(
      diffWith({
        tags: [{ entityType: 'tag', entityId: 'tag-pausado', name: 'GA4 - campaign', raw: { paused: true } }],
      }),
      [pending({ entityId: 'tag-pausado', qaStatus: 'approved' })]
    );

    expect(await screen.findByText('GA4 - campaign')).toBeInTheDocument();
    expect(screen.getByText('Pausado')).toBeInTheDocument();
    expect(screen.queryByText('Agregado')).not.toBeInTheDocument();
  });

  it('un tag en revisión o rechazado no aparece en la lista — no está listo para publicarse (eso vive en Pendientes)', async () => {
    renderDialog(
      diffWith({
        tags: [
          { entityType: 'tag', entityId: 'tag-revision', name: 'GA4 - click_banner', raw: {} },
          { entityType: 'tag', entityId: 'tag-rechazado', name: 'GA4 - view_item', raw: {} },
        ],
      }),
      [
        pending({ entityId: 'tag-revision', qaStatus: 'in_review' }),
        pending({
          entityId: 'tag-rechazado',
          qaStatus: 'approved',
          rejectedAt: '2026-01-02T00:00:00Z',
          rejectedNote: 'Falta un parámetro',
        }),
      ]
    );

    expect(await screen.findByText('No hay cambios para publicar en este workspace.')).toBeInTheDocument();
    expect(screen.queryByText('GA4 - click_banner')).not.toBeInTheDocument();
    expect(screen.queryByText('GA4 - view_item')).not.toBeInTheDocument();
  });

  it('un trigger nuevo sin dueño en el workspace aparece en la lista con el estado del bucket al que pertenece', async () => {
    renderDialog(diffWith({ triggers: [{ entityType: 'trigger', entityId: 'trig-1', name: 'Click en pagar', raw: {} }] }));

    expect(await screen.findByText('Click en pagar')).toBeInTheDocument();
    expect(screen.getByText('Agregado')).toBeInTheDocument();
  });

  it('"Publicar" dispara onConfirm una sola vez', async () => {
    const onConfirm = renderDialog(
      diffWith({ tags: [{ entityType: 'tag', entityId: 'tag-aprobado', name: 'GA4 - purchase', raw: {} }] }),
      [pending({ entityId: 'tag-aprobado', qaStatus: 'approved' })]
    );
    const user = userEvent.setup();

    // Sin botón "Cancelar" — es un Dialog normal, la X ya cierra (mismo criterio en todo el proyecto).
    expect(screen.queryByRole('button', { name: 'Cancelar' })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Publicar' }));
    await waitFor(() => expect(onConfirm).toHaveBeenCalledTimes(1));
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });
});
