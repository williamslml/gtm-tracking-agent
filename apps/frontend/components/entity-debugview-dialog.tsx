'use client';

import { ArrowLeft, Bug } from 'lucide-react';
import { useQaResult } from '../hooks/use-qa-result';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from './ui/dialog';
import { ErrorState } from './error-state';
import { Skeleton } from './ui/skeleton';
import type { QaInteraction } from '../lib/types';

function interactionLabel(interaction: QaInteraction): string {
  switch (interaction.type) {
    case 'goto':
      return `Ir a ${interaction.url}`;
    case 'click':
      return `Clic en ${interaction.selector}`;
    case 'fill':
      return `Completar ${interaction.selector} con "${interaction.value}"`;
    case 'wait':
      return `Esperar ${interaction.ms} ms`;
  }
}

type DotTone = 'neutral' | 'success' | 'warning' | 'danger';

const DOT_CLASS: Record<DotTone, string> = {
  neutral: 'bg-muted-foreground',
  success: 'bg-success',
  warning: 'bg-warning',
  danger: 'bg-destructive',
};

interface TimelineStep {
  time: string;
  title: string;
  detail?: string;
  tone: DotTone;
}

function TimelineItem({ step }: { step: TimelineStep }) {
  return (
    <div className="relative flex items-start gap-4 pl-1">
      <span className={`relative z-10 mt-1 h-2.5 w-2.5 shrink-0 rounded-full ${DOT_CLASS[step.tone]}`} aria-hidden="true" />
      <div className="flex flex-col gap-0.5">
        <span className="text-xs font-medium text-muted-foreground">{step.time}</span>
        <span className="text-sm font-semibold">{step.title}</span>
        {step.detail && <span className="text-xs text-muted-foreground">{step.detail}</span>}
      </div>
    </div>
  );
}

/**
 * Popup de DebugView (plantilla-ui-pendientes.htm, "Modal 3") — compartido
 * entre Pendientes y Aprobación. Timeline construido con los pasos REALES de
 * `qaSpec.interactions` (nunca timestamps inventados — el backend no los
 * guarda) más el resultado real de la corrida como paso final. Sin `qaSpec`
 * (legado o sin corrida todavía) → estado vacío explícito, no se fabrican pasos.
 */
export function EntityDebugviewDialog({
  pendingItemId,
  onOpenChange,
  onBack,
}: {
  pendingItemId: string | null;
  onOpenChange: (open: boolean) => void;
  onBack: () => void;
}) {
  const { data, isLoading, isError, error, refetch } = useQaResult(pendingItemId);

  const interactionSteps: TimelineStep[] =
    data?.qaSpec?.interactions.map((interaction, index) => ({
      time: `Paso ${index + 1}`,
      title: interactionLabel(interaction),
      tone: 'neutral',
    })) ?? [];

  const resultStep: TimelineStep | null = (() => {
    if (!data) return null;
    if (data.rejectedAt) {
      return { time: 'Resultado', title: 'Rechazado', detail: data.rejectedNote ?? undefined, tone: 'danger' };
    }
    // Antes que la rama genérica de 'approved': un item aprobado manualmente
    // (ARCHITECTURE.md 7.9) nunca tuvo un evento confirmado por Playwright —
    // decir "Evento recibido correctamente" acá sería una afirmación falsa
    // sobre lo que realmente pasó.
    if (data.manualApprovedAt) {
      return {
        time: 'Resultado',
        title: 'Aprobado manualmente',
        detail: data.manualApprovalNote ?? data.manualApprovedBy ?? undefined,
        tone: 'success',
      };
    }
    if (data.qaStatus === 'approved') {
      return {
        time: 'Resultado',
        title: 'El evento llegó',
        detail: data.lastQaResult?.expectedEvent,
        tone: 'success',
      };
    }
    if (data.qaStatus === 'manual_required') {
      return {
        time: 'Resultado',
        title: 'Bloqueado',
        detail: data.lastQaResult?.reason,
        tone: 'warning',
      };
    }
    if (data.qaStatus === 'in_review') {
      return { time: 'Resultado', title: 'En revisión', detail: data.lastQaResult?.reason, tone: 'warning' };
    }
    if (data.lastQaResult) {
      return { time: 'Resultado', title: 'No pasó la validación', detail: data.lastQaResult.reason ?? data.lastQaResult.error, tone: 'danger' };
    }
    return { time: 'Resultado', title: 'Todavía sin corrida', tone: 'neutral' };
  })();

  // Paso real de más (no inventado): si se corrió un preview manual
  // (ARCHITECTURE.md 7.8), queda como su propio paso ANTES del resultado
  // final — es una corrida real, distinta de la que hizo la automatización.
  const manualPreviewStep: TimelineStep | null =
    data?.manualPreviewAt && data.manualPreviewResult
      ? {
          time: 'Preview manual',
          title: data.manualPreviewResult.passed ? 'El evento llegó al dataLayer' : 'El evento no llegó al dataLayer',
          detail: data.manualPreviewBy ?? undefined,
          tone: data.manualPreviewResult.passed ? 'success' : 'danger',
        }
      : null;

  const steps = [...interactionSteps, ...(manualPreviewStep ? [manualPreviewStep] : []), ...(resultStep ? [resultStep] : [])];

  return (
    <Dialog open={pendingItemId !== null} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogDescription className="sr-only">
          Línea de tiempo real de la corrida de QA de este tag: pasos ejecutados y resultado final.
        </DialogDescription>
        {isLoading && (
          <div className="flex flex-col gap-3">
            <Skeleton className="h-8 w-48" />
            <Skeleton className="h-24 w-full" />
          </div>
        )}

        {isError && (
          <>
            <DialogHeader icon={Bug} variant="neutral" className="-mx-6 border-b border-divider px-6 pb-4">
              <DialogTitle>Línea de tiempo</DialogTitle>
            </DialogHeader>
            <ErrorState
              message={error instanceof Error ? error.message : 'No se pudo cargar la línea de tiempo.'}
              onRetry={() => refetch()}
            />
          </>
        )}

        {data && (
          <>
            <DialogHeader icon={Bug} variant="neutral" className="-mx-6 border-b border-divider px-6 pb-4">
              <DialogTitle>Línea de tiempo</DialogTitle>
            </DialogHeader>

            {!data.qaSpec ? (
              <p className="rounded-lg border border-dashed border-border p-4 text-center text-sm text-muted-foreground">
                Todavía no hay datos de esta corrida.
              </p>
            ) : (
              <div className="rounded-xl border border-border bg-muted/30 p-5">
                <div className="relative flex flex-col gap-5">
                  <div className="absolute bottom-1 left-[5px] top-1 w-px bg-border" aria-hidden="true" />
                  {steps.map((step, index) => (
                    <TimelineItem key={index} step={step} />
                  ))}
                </div>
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
              <span className="text-xs font-medium text-muted-foreground">
                {steps.length} {steps.length === 1 ? 'paso registrado' : 'pasos registrados'}
              </span>
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
