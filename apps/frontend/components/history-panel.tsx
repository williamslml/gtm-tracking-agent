'use client';

import { Suspense, useState, type MouseEvent } from 'react';
import { useIsMutating } from '@tanstack/react-query';
import { toast } from 'sonner';
import { AlertTriangle, Link2, Rocket } from 'lucide-react';
import { useActiveProperties } from '../hooks/use-active-properties';
import {
  usePublishHistory,
  useRollback,
  useRequestPublishHistoryDeletion,
  useCancelPublishHistoryDeletion,
} from '../hooks/use-publish-history';
import { useMyPropertyRole } from '../hooks/use-my-property-role';
import { formatDate, formatDays } from '../lib/catalog-format';
import { Badge } from './ui/badge';
import { Button } from './ui/button';
import { Card } from './ui/card';
import { ListSkeleton, PageContainer, PageHeader, PageSkeleton, PageToolbar } from './page-layout';
import { Popover, PopoverContent, PopoverTrigger } from './ui/popover';
import { ErrorState } from './error-state';
import { EmptyState } from './empty-state';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from './ui/alert-dialog';
import { ActivePropertySwitcher } from './active-property-switcher';
import { HistoryDetailDialog } from './history-detail-dialog';
import type { PublishHistoryEntry } from '../lib/types';

/**
 * Anatomía pedida explícitamente: un solo botón "Editar" (en vez de dos
 * botones sueltos) que abre un popup con "Revertir"/"Borrar" adentro.
 * Mientras hay un borrado pendiente, este slot muestra el estado y
 * "Cancelar eliminación" en su lugar (ver HistoryPendingDeletion abajo).
 */
function HistoryEntryActions({ entry, propertyAlias }: { entry: PublishHistoryEntry; propertyAlias: string }) {
  const [popoverOpen, setPopoverOpen] = useState(false);
  const [confirmAction, setConfirmAction] = useState<'revert' | 'delete' | null>(null);
  const rollback = useRollback(propertyAlias);
  const requestDeletion = useRequestPublishHistoryDeletion(propertyAlias);
  const { hasAtLeast: myRoleAtLeast } = useMyPropertyRole(propertyAlias);
  const canAct = myRoleAtLeast('approver');
  const isReverting = useIsMutating({ mutationKey: ['rollback', propertyAlias] }) > 0;

  function handleRevertConfirm() {
    if (isReverting) return;
    rollback.mutate(
      { targetVersionId: entry.containerVersionId },
      {
        onSuccess: () => toast.success(`Se revirtió a la versión #${entry.containerVersionId}.`),
        onError: (error) => toast.error(error instanceof Error ? error.message : 'No se pudo revertir.'),
      }
    );
  }

  function handleDeleteConfirm() {
    requestDeletion.mutate(entry.id, {
      onSuccess: (result) =>
        toast.success(
          `Esta versión se eliminará en ${formatDays(result.daysUntilDeletion)}. Puedes cancelarlo desde aquí.`
        ),
      onError: (error) => toast.error(error instanceof Error ? error.message : 'No se pudo eliminar.'),
    });
  }

  return (
    <div onClick={(event) => event.stopPropagation()}>
      <Popover open={popoverOpen} onOpenChange={setPopoverOpen}>
        <PopoverTrigger asChild>
          <Button variant="outline" size="sm">
            Editar
          </Button>
        </PopoverTrigger>
        <PopoverContent className="w-48 p-1">
          <button
            type="button"
            disabled={!canAct || isReverting}
            title={
              !canAct
                ? 'Necesitas ser aprobador o administrador de esta propiedad.'
                : isReverting
                  ? 'Ya se está revirtiendo una versión.'
                  : undefined
            }
            onClick={() => {
              setPopoverOpen(false);
              setConfirmAction('revert');
            }}
            className="w-full rounded-lg px-3 py-2 text-left text-sm transition-colors hover:bg-muted disabled:pointer-events-none disabled:opacity-50"
          >
            Revertir
          </button>
          <button
            type="button"
            disabled={!canAct}
            title={canAct ? undefined : 'Necesitas ser aprobador o administrador de esta propiedad.'}
            onClick={() => {
              setPopoverOpen(false);
              setConfirmAction('delete');
            }}
            className="w-full rounded-lg px-3 py-2 text-left text-sm text-destructive transition-colors hover:bg-destructive/10 disabled:pointer-events-none disabled:opacity-50"
          >
            Eliminar
          </button>
        </PopoverContent>
      </Popover>

      <AlertDialog open={confirmAction === 'revert'} onOpenChange={(open) => !open && setConfirmAction(null)}>
        <AlertDialogContent>
          <AlertDialogHeader icon={AlertTriangle}>
            <AlertDialogTitle>¿Revertir a esta versión?</AlertDialogTitle>
            <AlertDialogDescription>
              Se va a publicar la versión #{entry.containerVersionId} como la vigente, sin repetir el ciclo de QA.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancelar</AlertDialogCancel>
            <AlertDialogAction onClick={handleRevertConfirm} disabled={isReverting}>
              Revertir
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={confirmAction === 'delete'} onOpenChange={(open) => !open && setConfirmAction(null)}>
        <AlertDialogContent>
          <AlertDialogHeader icon={AlertTriangle}>
            <AlertDialogTitle>¿Eliminar esta versión del historial?</AlertDialogTitle>
            <AlertDialogDescription>
              Se elimina de verdad en 30 días. Mientras tanto puedes cancelarlo desde el mismo lugar donde aparece
              "Editar".
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancelar</AlertDialogCancel>
            <AlertDialogAction onClick={handleDeleteConfirm}>Eliminar</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

function HistoryPendingDeletion({ entry, propertyAlias }: { entry: PublishHistoryEntry; propertyAlias: string }) {
  const cancelDeletion = useCancelPublishHistoryDeletion(propertyAlias);

  function handleCancel(event: MouseEvent) {
    event.stopPropagation();
    cancelDeletion.mutate(entry.id, {
      onSuccess: () => toast.success('Se canceló la eliminación de esta versión.'),
      onError: (error) => toast.error(error instanceof Error ? error.message : 'No se pudo cancelar.'),
    });
  }

  return (
    <div className="flex flex-col items-end gap-1 text-xs text-muted-foreground">
      <span>Se eliminará en {formatDays(entry.daysUntilDeletion ?? 0)}.</span>
      <button
        type="button"
        onClick={handleCancel}
        disabled={cancelDeletion.isPending}
        className="font-semibold text-foreground hover:underline"
      >
        Cancelar eliminación
      </button>
    </div>
  );
}

export function HistoryPanel() {
  return (
    <Suspense fallback={null}>
      <HistoryPanelInner />
    </Suspense>
  );
}

function HistoryPanelInner() {
  const {
    activeAliases,
    isLoading: isLoadingProperty,
    isError: isErrorProperty,
    error: propertyError,
    refetch: refetchProperty,
  } = useActiveProperties();
  const [viewedAlias, setViewedAlias] = useState<string | null>(null);
  const activeAlias = (viewedAlias && activeAliases.includes(viewedAlias) ? viewedAlias : activeAliases[0]) ?? null;
  const { data: history, isLoading, isError, error, refetch } = usePublishHistory(activeAlias);
  const [selectedEntry, setSelectedEntry] = useState<PublishHistoryEntry | null>(null);

  if (isLoadingProperty) {
    return <PageSkeleton width="narrow" rows={3} />;
  }

  if (isErrorProperty) {
    return (
      <PageContainer width="narrow">
        <PageHeader title="Historial de publicaciones" />
        <ErrorState
          message={propertyError instanceof Error ? propertyError.message : 'No se pudieron cargar las propiedades.'}
          onRetry={() => refetchProperty()}
        />
      </PageContainer>
    );
  }

  if (!activeAlias) {
    return (
      <PageContainer width="narrow">
        <PageHeader title="Historial de publicaciones" />
        <EmptyState icon={Link2} message="Conecta una propiedad de GTM para ver su historial." />
      </PageContainer>
    );
  }

  return (
    <PageContainer id="history-panel" testId="history-panel" width="narrow">
      <PageHeader title="Historial de publicaciones" />
      <PageToolbar
        start={<ActivePropertySwitcher activeAliases={activeAliases} selected={activeAlias ?? ''} onChange={setViewedAlias} />}
      />

      {isLoading && <ListSkeleton />}

      {isError && (
        <ErrorState
          message={error instanceof Error ? error.message : 'No se pudo cargar el historial.'}
          onRetry={() => refetch()}
        />
      )}

      {!isLoading && !isError && history?.length === 0 && (
        <EmptyState icon={Rocket} message="Todavía no se publicó nada en esta propiedad." />
      )}

      {!isLoading && !isError && history && history.length > 0 && (
        // Una sola tarjeta con filas divididas (antes, una tarjeta suelta por versión): se lee como una línea de tiempo.
        <Card className="divide-y divide-border overflow-hidden">
          {history.map((entry, index) => {
            const isLive = index === 0;
            return (
              // La fila no es un control: contiene sus propios botones (Editar, Revertir…)
              // y un botón dentro de otro no se puede usar con teclado ni lector de
              // pantalla. Abrir el detalle es el botón del título; el clic en el resto
              // de la fila es solo un atajo de mouse (las acciones frenan la propagación).
              <div
                key={entry.id}
                data-testid="history-row"
                onClick={() => setSelectedEntry(entry)}
                className="flex cursor-pointer flex-wrap items-center justify-between gap-3 px-4 py-3.5 transition-colors hover:bg-muted/50"
              >
                <div className="flex min-w-0 items-start gap-3">
                  <span
                    aria-hidden="true"
                    className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${isLive ? 'bg-success' : 'bg-border'}`}
                  />
                  <div className="flex min-w-0 flex-col gap-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={(event) => {
                        event.stopPropagation();
                        setSelectedEntry(entry);
                      }}
                      className="rounded-sm text-left text-sm font-medium hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      Versión #{entry.containerVersionId}
                    </button>
                    {entry.isRollback && <Badge variant="default">Revertida</Badge>}
                  </div>
                  <span className="text-xs text-muted-foreground">
                    {formatDate(entry.publishedAt)} por {entry.approvedBy}
                    {entry.isRollback && entry.rolledBackFromVersionId
                      ? ` · revirtió #${entry.rolledBackFromVersionId}`
                      : ''}
                  </span>
                  </div>
                </div>
                {isLive ? (
                  <Button variant="success" size="sm" disabled className="disabled:opacity-100">
                    Vigente
                  </Button>
                ) : entry.deletedAt ? (
                  <HistoryPendingDeletion entry={entry} propertyAlias={activeAlias} />
                ) : (
                  <HistoryEntryActions entry={entry} propertyAlias={activeAlias} />
                )}
              </div>
            );
          })}
        </Card>
      )}

      <HistoryDetailDialog
        entry={selectedEntry}
        propertyAlias={activeAlias}
        onOpenChange={(open) => !open && setSelectedEntry(null)}
      />
    </PageContainer>
  );
}
