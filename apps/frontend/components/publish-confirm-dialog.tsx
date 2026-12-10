'use client';

import { useEffect } from 'react';
import { CheckCircle2, Loader2, PauseCircle, Rocket } from 'lucide-react';
import { Button } from './ui/button';
import { Badge } from './ui/badge';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from './ui/dialog';
import type { PendingItem, WorkspaceDiff } from '../lib/types';
import type { ApprovalTab } from '../lib/publish-outcome';
import { buildApprovalTabs } from '../lib/approval-buckets';
import { orphanStateBadge, tagStateBadge } from './approval-tag-contexts-section';
import type { EntityStatusBadge } from './entity-status-table';

/** Cómo se muestra una fila que no entra en esta publicación porque no se marcó. */
const STAYS_PAUSED_BADGE: EntityStatusBadge = { label: 'Pausado', variant: 'warning', icon: PauseCircle };

/**
 * Popup previo a "Publicar": una sola lista con TODO lo que se va a publicar
 * — Aprobación ya filtró por QA antes de mostrar nada (isReadyForApprovalQueue),
 * así que acá no hay "bloqueados", solo el estado real de cada fila (mismo
 * vocabulario y misma fuente — lib/tag-context.ts — que el panel de
 * Aprobación, para que popup y filas nunca se contradigan).
 *
 * Mismo lenguaje visual que el popup de "Ejecutar" de Pendientes
 * (pending-execute-fab.tsx, pedido explícito) — encabezado con ícono,
 * lista en una caja con borde y filas separadas por línea, un solo botón de
 * acción, y el mismo estado de procesando/éxito con la burbuja — real
 * (isPending/isSuccess de la mutation), nunca un timeout fijo.
 */
export function PublishConfirmDialog({
  open,
  onOpenChange,
  diff,
  pendingItems,
  selectedIds = [],
  onConfirm,
  isPending,
  isSuccess,
  reset,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  diff: WorkspaceDiff;
  pendingItems: PendingItem[] | undefined;
  /**
   * Pending items marcados en el panel de Aprobación. Con alguno marcado, todos
   * los tags con cambios que no se marcaron quedan en pausa (también los que no
   * tienen validación propia); las eliminaciones y los triggers y variables se
   * publican siempre.
   */
  selectedIds?: string[];
  onConfirm: () => void;
  isPending: boolean;
  isSuccess: boolean;
  reset: () => void;
}) {
  // Mismo cálculo que la lista del panel: lo que se confirma es lo que se veía.
  const { addedTab, modifiedTab, removedTab } = buildApprovalTabs({ alias: '', diff, pendingItems }, null);
  const tabs: Array<[ApprovalTab, typeof addedTab]> = [
    ['added', addedTab],
    ['modified', modifiedTab],
    ['removed', removedTab],
  ];
  const hasSelection = selectedIds.length > 0;
  const rows: Array<{ key: string; name: string; badge: EntityStatusBadge }> = tabs.flatMap(([tab, view]) => [
    ...view.contexts.map((context) => {
      const item = context.tag.pendingItem;
      // Con selección, todo tag con cambios que no se marcó queda en pausa, tenga o no
      // validación propia (los eliminados no se pueden dejar fuera: se publican siempre).
      const staysPaused = hasSelection && tab !== 'removed' && !(item !== undefined && selectedIds.includes(item.id));
      return {
        key: `${tab}:tag:${context.tag.entity.entityId}`,
        name: context.tag.entity.name,
        badge: staysPaused ? STAYS_PAUSED_BADGE : tagStateBadge(context.tag.entity, tab),
      };
    }),
    ...view.otherChanges.map(({ row }) => ({
      key: `${tab}:${row.entity.entityType}:${row.entity.entityId}`,
      name: row.entity.name,
      badge: orphanStateBadge(tab),
    })),
  ]);

  useEffect(() => {
    if (!isSuccess || !open) return;
    const timeout = setTimeout(() => {
      onOpenChange(false);
      reset();
    }, 1200);
    return () => clearTimeout(timeout);
  }, [isSuccess, open, onOpenChange, reset]);

  return (
    <Dialog open={open} onOpenChange={(next) => !isPending && onOpenChange(next)}>
      <DialogContent>
        <DialogDescription className="sr-only">
          Confirma qué se va a publicar en este workspace antes de crear y publicar la versión real en GTM.
        </DialogDescription>
        {!isPending && !isSuccess && (
          <>
            <DialogHeader icon={Rocket} variant="neutral">
              <DialogTitle>Confirmar publicación</DialogTitle>
            </DialogHeader>
            <p className="mb-3 text-sm text-muted-foreground">
              {hasSelection
                ? 'Se publican solo los tags marcados. Los demás tags con cambios quedan en pausa y pueden ir en otra publicación. Las eliminaciones y los cambios de triggers y variables se incluyen siempre.'
                : 'Esto es lo que se va a publicar en este workspace.'}
            </p>

            {rows.length === 0 ? (
              <p className="text-sm text-muted-foreground">No hay cambios para publicar en este workspace.</p>
            ) : (
              <div className="flex max-h-64 flex-col divide-y divide-border overflow-y-auto rounded-lg border border-border">
                {rows.map((entry) => (
                  <div key={entry.key} className="flex items-center justify-between gap-3 p-3 text-sm">
                    <span className="min-w-0 truncate">{entry.name}</span>
                    <Badge variant={entry.badge.variant} className="w-28 justify-center">
                      <entry.badge.icon className="mr-1 h-3 w-3" aria-hidden="true" />
                      {entry.badge.label}
                    </Badge>
                  </div>
                ))}
              </div>
            )}

            <div className="mt-4 flex justify-end">
              <Button onClick={() => onConfirm()}>Publicar</Button>
            </div>
          </>
        )}

        {(isPending || isSuccess) && (
          <div className="flex flex-col items-center gap-4 px-4 py-8 text-center">
            <div
              className={
                isSuccess
                  ? 'flex h-16 w-16 items-center justify-center rounded-full bg-success-subtle text-success-subtle-foreground'
                  : 'flex h-16 w-16 items-center justify-center rounded-full bg-muted text-muted-foreground'
              }
            >
              {isSuccess ? <CheckCircle2 className="h-7 w-7" aria-hidden="true" /> : <Loader2 className="h-7 w-7 animate-spin" aria-hidden="true" />}
            </div>
            <div>
              <p className="text-sm font-semibold">{isSuccess ? '¡Listo!' : 'Procesando información…'}</p>
              <p className="text-xs text-muted-foreground">
                {isSuccess ? 'La versión se publicó.' : 'Creando y publicando la versión.'}
              </p>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
