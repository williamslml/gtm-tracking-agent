'use client';

import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import {
  ArrowLeft,
  Bug,
  CheckCircle2,
  ExternalLink,
  FlaskConical,
  ShieldAlert,
} from 'lucide-react';
import { useQaResult } from '../hooks/use-qa-result';
import { useManualPreviewOpened } from '../hooks/use-manual-preview-opened';
import { useManualQaLink } from '../hooks/use-manual-qa-link';
import { useApproveManually } from '../hooks/use-approve-manually';
import { useMyPropertyRole } from '../hooks/use-my-property-role';

import { Button } from './ui/button';
import { Textarea } from './ui/textarea';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from './ui/dialog';
import { ErrorState } from './error-state';
import { Skeleton } from './ui/skeleton';
import { CapturedData, DiscoveryScreenshot, QaResultSummary, QaTextBlock } from './qa-result-parts';

function formatDateTime(iso: string): string {
  return new Date(iso).toLocaleString('es', { dateStyle: 'medium', timeStyle: 'short' });
}

/**
 * Popup de evidencia (plantilla-ui-pendientes.htm, "Modal 2") — compartido
 * entre Pendientes y Aprobación (misma data que qa-evidence-dialog.tsx de
 * Catálogo: Evento esperado, Estado, Nota del rechazo, Motivo, Datos
 * capturados; ningún dato se pierde), controlado externamente (abre/cierra
 * desde el estado de navegación del panel) para poder encadenar
 * Volver/Ver DebugView. Catálogo sigue con su propio qa-evidence-dialog.tsx,
 * sin tocar.
 */
export function EntityEvidenceDialog({
  pendingItemId,
  propertyAlias,
  onOpenChange,
  onBack,
  onOpenDebugView,
}: {
  pendingItemId: string | null;
  /** Necesario solo para el botón "Abrir QA manual" (manual_required) — la propiedad del item, no la de la sesión. */
  propertyAlias: string | null;
  onOpenChange: (open: boolean) => void;
  onBack: () => void;
  onOpenDebugView: () => void;
}) {
  const { data, isLoading, isError, error, refetch } = useQaResult(pendingItemId);
  const manualPreviewOpened = useManualPreviewOpened(propertyAlias);
  const approveManually = useApproveManually(propertyAlias);
  const { hasAtLeast: myRoleAtLeast } = useMyPropertyRole(pendingItemId !== null ? propertyAlias : null);
  const [approvalNote, setApprovalNote] = useState('');
  const [showApprovalForm, setShowApprovalForm] = useState(false);
  const { reset: resetApproval } = approveManually;
  useEffect(() => {
    resetApproval();
    setApprovalNote('');
    setShowApprovalForm(false);
  }, [pendingItemId, resetApproval]);

  // El link firmado se pide al abrir el diálogo (no en el clic): así el clic
  // puede abrir la pestaña de forma síncrona y el navegador no lo bloquea.
  const qaLink = useManualQaLink(
    pendingItemId && propertyAlias && data?.qaSpec?.eventConfig
      ? {
          propertyAlias,
          baseUrl: data.qaSpec.baseUrl,
          expectedEvent: data.qaSpec.expectedEvent,
          eventConfig: data.qaSpec.eventConfig,
        }
      : null
  );

  function handleOpenManualQa() {
    if (!pendingItemId || !qaLink.data) return;
    // window.open primero y sin esperar el POST — así el navegador lo trata
    // como resultado directo del click y nunca lo bloquea como popup.
    window.open(qaLink.data, '_blank', 'noopener,noreferrer');
    manualPreviewOpened.mutate(pendingItemId);
  }

  function handleConfirmApproveManually() {
    if (!pendingItemId || !approvalNote.trim()) return;
    approveManually.mutate(
      { pendingItemId, note: approvalNote.trim() },
      {
        onSuccess: () => {
          toast.success('Se registró la aprobación manual.');
          setShowApprovalForm(false);
        },
        onError: (mutationError) =>
          toast.error(mutationError instanceof Error ? mutationError.message : 'No se pudo registrar la aprobación.'),
      }
    );
  }

  return (
    <Dialog open={pendingItemId !== null} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogDescription className="sr-only">
          Detalle de la validación de QA de este tag: evento esperado, estado y datos capturados.
        </DialogDescription>
        {isLoading && (
          <div className="flex flex-col gap-3">
            <Skeleton className="h-8 w-48" />
            <Skeleton className="h-24 w-full" />
          </div>
        )}

        {isError && (
          <>
            <DialogHeader icon={FlaskConical} variant="neutral" className="-mx-6 border-b border-divider px-6 pb-4">
              <DialogTitle>Detalle de validación</DialogTitle>
            </DialogHeader>
            <ErrorState
              message={error instanceof Error ? error.message : 'No se pudo cargar el detalle de validación.'}
              onRetry={() => refetch()}
            />
          </>
        )}

        {data && (
          <>
            <DialogHeader icon={FlaskConical} variant="neutral" className="-mx-6 border-b border-divider px-6 pb-4">
              <DialogTitle>Detalle de validación</DialogTitle>
            </DialogHeader>

            {!data.lastQaResult && !data.rejectedAt ? (
              <p className="rounded-lg border border-dashed border-border p-4 text-center text-sm text-muted-foreground">
                Todavía no se validó este tag.
              </p>
            ) : (
              <div className="flex flex-col gap-4">
                <QaResultSummary data={data} />

                <DiscoveryScreenshot data={data} />

                {data.rejectedNote && <QaTextBlock title="Nota del rechazo" text={data.rejectedNote} />}

                {data.lastQaResult?.reason && data.qaStatus !== 'manual_required' && (
                  <QaTextBlock title="Motivo" text={data.lastQaResult.reason} />
                )}

                {/* Auditoría de la aprobación manual — se muestra sin importar el qaStatus actual (ya es 'approved' para cuando esto existe), para que quede visible quién anuló el bloqueo y por qué. */}
                {data.manualApprovedAt && (
                  <div className="flex flex-col gap-1 rounded-lg border border-success/30 bg-success-subtle p-3">
                    <span className="flex items-center gap-1.5 text-xs font-medium uppercase tracking-wide text-success-subtle-foreground">
                      <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                      Aprobado manualmente
                    </span>
                    <p className="text-sm text-success-subtle-foreground">
                      {data.manualApprovedBy} · {formatDateTime(data.manualApprovedAt)}
                    </p>
                    {data.manualApprovalNote && <p className="text-sm text-success-subtle-foreground">{data.manualApprovalNote}</p>}
                  </div>
                )}

                {/* Una sola tarjeta: ícono + título en una línea, el motivo real como único texto
                    (nunca repetido en un bloque "Motivo" aparte), y las dos acciones apiladas a
                    todo el ancho — sin sub-cajas anidadas para el paso de la nota. */}
                {/* bg-warning-surface/text-warning-surface-foreground: tokens propios de esta
                    tarjeta (globals.css), separados a propósito de bg-warning-subtle que usan
                    los badges de estado — así ajustar el fondo acá no mueve los badges. */}
                {data.qaStatus === 'manual_required' && !data.rejectedAt && (
                  <div className="flex flex-col gap-3 rounded-xl border border-warning/30 bg-warning-surface p-4">
                    <div className="flex flex-col gap-1">
                      <span className="flex items-center gap-2 text-sm font-semibold text-warning-surface-foreground">
                        <ShieldAlert className="h-4 w-4 shrink-0" aria-hidden="true" />
                        Revisión manual necesaria
                      </span>
                      <p className="text-sm text-warning-surface-foreground">
                        {data.lastQaResult?.reason ??
                          'La automatización no pudo completar esta prueba. Abre el QA manual para revisar la pantalla real antes de tomar una decisión.'}
                      </p>
                    </div>

                    <div className="flex flex-col gap-2">
                      {data.qaSpec?.eventConfig ? (
                        <>
                          <Button className="w-full" onClick={handleOpenManualQa} disabled={!qaLink.data}>
                            <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                            Abrir QA manual
                          </Button>
                          {qaLink.isError && (
                            <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                              <span>No se pudo preparar el enlace del QA manual.</span>
                              <Button type="button" variant="outline" size="sm" onClick={() => void qaLink.refetch()}>
                                Reintentar
                              </Button>
                            </div>
                          )}
                        </>
                      ) : (
                        <p className="text-xs text-muted-foreground">
                          Este tag no tiene la configuración necesaria para preparar un QA manual.
                        </p>
                      )}

                      {data.manualPreviewAt && (
                        <p className="text-xs text-muted-foreground">
                          Última vez que se abrió: {data.manualPreviewBy}, {formatDateTime(data.manualPreviewAt)}
                        </p>
                      )}

                      {myRoleAtLeast('approver') &&
                        (!showApprovalForm ? (
                          <Button variant="outline" className="w-full" onClick={() => setShowApprovalForm(true)}>
                            <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                            Aprobar
                          </Button>
                        ) : (
                          <div className="flex flex-col gap-2">
                            <label htmlFor="approval-note" className="text-xs text-muted-foreground">
                              Deja constancia de qué revisaste. Queda registrado con tu usuario y la fecha.
                            </label>
                            <Textarea
                              id="approval-note"
                              placeholder="Ej: el evento llega bien, el bloqueo es del sitio."
                              value={approvalNote}
                              onChange={(event) => setApprovalNote(event.target.value)}
                            />
                            <div className="flex justify-end gap-2">
                              <Button
                                variant="ghost"
                                size="sm"
                                onClick={() => setShowApprovalForm(false)}
                                disabled={approveManually.isPending}
                              >
                                Cancelar
                              </Button>
                              <Button
                                variant="success"
                                size="sm"
                                onClick={handleConfirmApproveManually}
                                disabled={approveManually.isPending || approvalNote.trim().length === 0}
                              >
                                <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                                {approveManually.isPending ? 'Registrando…' : 'Confirmar aprobación'}
                              </Button>
                            </div>
                          </div>
                        ))}
                    </div>
                  </div>
                )}

                <CapturedData data={data} />
              </div>
            )}

            <div className="-mx-6 -mb-6 flex items-center justify-between border-t border-divider px-6 py-4">
              <button
                type="button"
                onClick={onBack}
                className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
              >
                <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
                Volver
              </button>
              <Button variant="outline" size="sm" onClick={onOpenDebugView}>
                <Bug className="h-3.5 w-3.5" aria-hidden="true" />
                Ver línea de tiempo
              </Button>
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
