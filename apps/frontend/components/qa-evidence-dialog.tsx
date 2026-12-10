'use client';

import { ArrowLeft } from 'lucide-react';
import { useQaResult } from '../hooks/use-qa-result';
import { Button } from './ui/button';
import { DialogDescription, DialogHeader, DialogTitle } from './ui/dialog';
import { ErrorState } from './error-state';
import { Skeleton } from './ui/skeleton';
import { CapturedData, DiscoveryScreenshot, QaResultSummary, QaTextBlock } from './qa-result-parts';

/**
 * REQUIREMENTS.md "④"/"⑤" piden mostrar "resultado del test, parámetros
 * capturados" — mismo lenguaje visual que el resto de los popups de detalle
 * (header con ícono, tarjetas con borde, filas para los datos capturados)
 * en vez del volcado de JSON crudo que tenía antes.
 *
 * Es una VISTA, no un dialog propio (pedido explícito: "no debería abrir
 * otro popup encima, debería abrir ahí mismo con un botón de retroceder")
 * — `CatalogDetailDialog` la monta dentro de su mismo `DialogContent` en
 * vez de anidar un segundo `Dialog`. Al montarse recién ahí, `useQaResult`
 * no dispara la consulta hasta que el usuario entra a esta vista (mismo
 * efecto que antes lograba con `open ? id : null`, ahora vía mount/unmount).
 */
export function QaEvidenceView({ pendingItemId, onBack }: { pendingItemId: string; onBack: () => void }) {
  const { data, isLoading, isError, error, refetch } = useQaResult(pendingItemId);

  return (
    <>
      <DialogHeader>
        <div className="flex items-center gap-1.5">
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="-ml-2 h-7 w-7"
            aria-label="Volver"
            onClick={onBack}
          >
            <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          </Button>
          <DialogTitle>Detalle de validación</DialogTitle>
        </div>
      </DialogHeader>
      <DialogDescription className="sr-only">
        Detalle de la validación de QA de este evento del catálogo.
      </DialogDescription>

      {isLoading && (
        <div className="flex flex-col gap-3">
          <Skeleton className="h-8 w-48" />
          <Skeleton className="h-24 w-full" />
        </div>
      )}

      {isError && (
        <ErrorState
          message={error instanceof Error ? error.message : 'No se pudo cargar el detalle de validación.'}
          onRetry={() => refetch()}
        />
      )}

      {data && (
        <>
          {!data.lastQaResult && !data.rejectedAt ? (
            <p className="rounded-lg border border-dashed border-border p-4 text-center text-sm text-muted-foreground">
              Todavía no se validó este evento.
            </p>
          ) : (
            <div className="flex flex-col gap-4">
              <QaResultSummary data={data} showManualApproval />

              <DiscoveryScreenshot data={data} />

              {data.rejectedNote && <QaTextBlock title="Nota del rechazo" text={data.rejectedNote} />}

              {data.lastQaResult?.reason && <QaTextBlock title="Motivo" text={data.lastQaResult.reason} />}

              {data.manualApprovedAt && (
                <div className="flex flex-col gap-1 rounded-lg border border-success/30 bg-success-subtle p-3">
                  <span className="text-xs font-medium uppercase tracking-wide text-success-subtle-foreground">
                    Aprobado manualmente
                  </span>
                  <p className="text-sm text-success-subtle-foreground">{data.manualApprovedBy}</p>
                  {data.manualApprovalNote && (
                    <p className="text-sm text-success-subtle-foreground">{data.manualApprovalNote}</p>
                  )}
                </div>
              )}

              <CapturedData data={data} />
            </div>
          )}
        </>
      )}
    </>
  );
}
