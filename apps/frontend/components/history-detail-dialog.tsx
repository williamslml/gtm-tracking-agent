'use client';

import { useEffect, useState } from 'react';
import { CalendarClock, ChevronLeft, ChevronRight, Link2, Rocket, UserRound } from 'lucide-react';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from './ui/dialog';
import { Badge } from './ui/badge';
import { Skeleton } from './ui/skeleton';
import { ErrorState } from './error-state';
import { useCatalog } from '../hooks/use-catalog';
import { useEventContracts } from '../hooks/use-event-contracts';
import { CatalogEventDetail, findContractForEvent } from './catalog-event-detail';
import { CATALOG_STATUS_BADGE_VARIANT, CATALOG_STATUS_LABEL } from '../lib/catalog-status';
import { formatDate, formatDays } from '../lib/catalog-format';
import type { PublishHistoryEntry } from '../lib/types';

/** Detalle de una versión del Historial: metadata + los eventos publicados en esa versión (published_events_catalog, filtrado por container_version_id, ver catalog/query.ts). */
export function HistoryDetailDialog({
  entry,
  propertyAlias,
  onOpenChange,
}: {
  entry: PublishHistoryEntry | null;
  propertyAlias: string;
  onOpenChange: (open: boolean) => void;
}) {
  const [selectedEventId, setSelectedEventId] = useState<string | null>(null);
  useEffect(() => setSelectedEventId(null), [entry?.id]);

  const { data: events, isLoading, isError, refetch } = useCatalog(
    { propertyAlias, containerVersionId: entry?.containerVersionId },
    { enabled: entry !== null }
  );
  const { data: contracts } = useEventContracts(entry !== null ? propertyAlias : null);
  const selectedEvent = events?.find((row) => row.id === selectedEventId) ?? null;

  return (
    <Dialog open={entry !== null} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        {entry && (
          <>
            {selectedEvent && (
              <button
                type="button"
                onClick={() => setSelectedEventId(null)}
                className="mb-3 flex w-fit items-center gap-1 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
              >
                <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
                Versión #{entry.containerVersionId}
              </button>
            )}

            {selectedEvent ? (
              <DialogHeader icon={Rocket} variant="neutral">
                <DialogTitle>{selectedEvent.eventName}</DialogTitle>
              </DialogHeader>
            ) : (
              <DialogHeader icon={Rocket} variant="neutral">
                <DialogTitle>Versión #{entry.containerVersionId}</DialogTitle>
                <DialogDescription>Publicada en {propertyAlias}</DialogDescription>
                {(entry.isRollback || entry.deletedAt) && (
                  <div className="flex flex-wrap gap-1.5 pt-1">
                    {entry.isRollback && <Badge variant="default">Revirtió #{entry.rolledBackFromVersionId}</Badge>}
                    {entry.deletedAt && <Badge variant="warning" title={`Se elimina en ${formatDays(entry.daysUntilDeletion ?? 0)}`}>Por eliminar</Badge>}
                  </div>
                )}
              </DialogHeader>
            )}

            {selectedEvent ? (
              <CatalogEventDetail row={selectedEvent} />
            ) : (
              <div className="flex flex-col gap-5">
                <div className="grid grid-cols-2 gap-3 rounded-lg border border-border p-3">
                  <div className="flex items-start gap-2">
                    <CalendarClock className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                    <div className="flex min-w-0 flex-col">
                      <span className="text-xs text-muted-foreground">Publicado</span>
                      <span className="truncate text-sm font-medium">{formatDate(entry.publishedAt)}</span>
                    </div>
                  </div>
                  <div className="flex items-start gap-2">
                    <UserRound className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                    <div className="flex min-w-0 flex-col">
                      <span className="text-xs text-muted-foreground">Publicado por</span>
                      <span className="truncate text-sm font-medium">{entry.approvedBy}</span>
                    </div>
                  </div>
                </div>

                <div className="flex flex-col gap-2">
                  <span className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                    Eventos publicados{events && events.length > 0 ? ` (${events.length})` : ''}
                  </span>

                  {isLoading ? (
                    <div className="flex flex-col gap-2">
                      <Skeleton className="h-12 w-full" />
                      <Skeleton className="h-12 w-full" />
                    </div>
                  ) : isError ? (
                    <ErrorState message="No se pudieron cargar los eventos de esta versión." onRetry={() => void refetch()} />
                  ) : events && events.length > 0 ? (
                    <div className="flex flex-col divide-y divide-border overflow-hidden rounded-lg border border-border">
                      {events.map((row) => {
                        const contract = findContractForEvent(row, contracts);
                        return (
                          <div
                            key={row.id}
                            role="button"
                            tabIndex={0}
                            onClick={() => setSelectedEventId(row.id)}
                            onKeyDown={(event) => {
                              if (event.key === 'Enter' || event.key === ' ') setSelectedEventId(row.id);
                            }}
                            className="flex cursor-pointer items-center justify-between gap-3 p-3 transition-colors hover:bg-muted/50"
                          >
                            <div className="flex min-w-0 flex-col gap-0.5">
                              <span className="flex items-center gap-1.5 truncate text-sm font-medium">
                                {row.eventName}
                                {contract && <Link2 className="h-3 w-3 shrink-0 text-primary" aria-hidden="true" />}
                              </span>
                              <span className="truncate text-xs text-muted-foreground">
                                {row.tagName} · {row.triggerName}
                              </span>
                            </div>
                            <div className="flex shrink-0 items-center gap-2">
                              <Badge variant={CATALOG_STATUS_BADGE_VARIANT[row.status]}>
                                {CATALOG_STATUS_LABEL[row.status]}
                              </Badge>
                              <ChevronRight className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  ) : (
                    <p className="rounded-lg border border-dashed border-border p-4 text-center text-sm text-muted-foreground">
                      No hay eventos registrados para esta versión.
                    </p>
                  )}
                </div>
              </div>
            )}
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
