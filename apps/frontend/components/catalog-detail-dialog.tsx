'use client';

import { useEffect, useState } from 'react';
import { CalendarClock, FlaskConical, Tag, UserRound } from 'lucide-react';
import { Button } from './ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from './ui/dialog';
import { CatalogEventDetail, extractPendingItemId } from './catalog-event-detail';
import { formatDate } from '../lib/catalog-format';
import { QaEvidenceView } from './qa-evidence-dialog';
import { CatalogValidationSection } from './catalog-validation-section';
import type { CatalogRow } from '../lib/types';

/**
 * Detalle completo de una fila del catálogo (REQUIREMENTS.md "⑤") — mismo
 * cuerpo (CatalogEventDetail) que usa el popup de "Ver detalle" del
 * Historial, para que se vean igual. "Ver detalles de validación" es una
 * SEGUNDA VISTA del mismo `DialogContent` (pedido explícito: "no debería
 * abrir otro popup encima, debería abrir ahí mismo con un botón de
 * retroceder"), no un dialog anidado — mismo patrón que el picker de
 * parámetros de Knowledge (`knowledge-panel.tsx`, `EventDialog`).
 */
export function CatalogDetailDialog({
  row,
  onOpenChange,
}: {
  row: CatalogRow | null;
  onOpenChange: (open: boolean) => void;
}) {
  const [view, setView] = useState<'detail' | 'evidence'>('detail');

  // Vuelve a la vista de detalle cada vez que se abre una fila distinta (o
  // se cierra) — nunca queda "atascado" en la vista de evidencia de la fila
  // anterior.
  useEffect(() => {
    setView('detail');
  }, [row]);

  const pendingItemId = row?.qaEvidenceUrl ? extractPendingItemId(row.qaEvidenceUrl) : null;

  return (
    <Dialog open={row !== null} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        {row &&
          (view === 'evidence' && pendingItemId ? (
            <QaEvidenceView pendingItemId={pendingItemId} onBack={() => setView('detail')} />
          ) : (
            <>
              <DialogHeader icon={Tag} variant="neutral">
                <DialogTitle>{row.eventName}</DialogTitle>
              </DialogHeader>
              <DialogDescription className="sr-only">
                Detalle del evento {row.eventName} en el catálogo: tag, trigger y parámetros.
              </DialogDescription>

              <div className="flex flex-col gap-4">
                <div className="grid grid-cols-2 gap-3 rounded-lg border border-border p-3">
                  <div className="flex items-start gap-2">
                    <CalendarClock className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                    <div className="flex min-w-0 flex-col">
                      <span className="text-xs text-muted-foreground">Publicado</span>
                      <span className="truncate text-sm font-medium">{formatDate(row.publishedAt)}</span>
                    </div>
                  </div>
                  <div className="flex items-start gap-2">
                    <UserRound className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                    <div className="flex min-w-0 flex-col">
                      <span className="text-xs text-muted-foreground">Publicado por</span>
                      <span className="truncate text-sm font-medium">{row.approvedBy}</span>
                    </div>
                  </div>
                </div>

                <CatalogValidationSection row={row} />

                <CatalogEventDetail row={row} />

                {pendingItemId && (
                  <Button variant="outline" size="sm" className="w-full" onClick={() => setView('evidence')}>
                    <FlaskConical className="h-3.5 w-3.5" aria-hidden="true" />
                    Ver detalle de validación
                  </Button>
                )}
              </div>
            </>
          ))}
      </DialogContent>
    </Dialog>
  );
}
