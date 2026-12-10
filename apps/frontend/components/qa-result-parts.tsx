/**
 * Partes del detalle de validación que comparten Catálogo (qa-evidence-dialog)
 * y Pendientes/Aprobación (entity-evidence-dialog).
 */
import { CheckCircle2, Clock, ShieldAlert, TriangleAlert, XCircle } from 'lucide-react';
import { capturedEventData } from '../lib/evidence';
import type { useQaResult } from '../hooks/use-qa-result';

type QaResultData = NonNullable<ReturnType<typeof useQaResult>['data']>;

/**
 * Distinto a propósito del badge global (`lib/qa-status.ts` usa "En revisión"):
 * en el detalle se nombra "Requiere revisión".
 */
const RESULT_STATUS_LABEL: Record<string, string> = {
  pending: 'Pendiente',
  paused: 'Pausado',
  approved: 'Aprobado',
  in_review: 'En revisión',
  manual_required: 'Bloqueado',
};

const SECTION_TITLE = 'text-xs font-medium uppercase tracking-wide text-muted-foreground';

function formatCapturedValue(value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (value === null || value === undefined) return '—';
  return JSON.stringify(value);
}

/** Primero la marca de rechazo, después el resultado de la prueba. */
function resultStatus(data: QaResultData, showManualApproval: boolean) {
  if (data.rejectedAt) return { icon: XCircle, color: 'text-destructive', label: 'Rechazado' };
  if (showManualApproval && data.manualApprovedAt) {
    return { icon: CheckCircle2, color: 'text-success', label: 'Aprobado manualmente' };
  }
  const label = RESULT_STATUS_LABEL[data.qaStatus] ?? 'Pendiente';
  if (data.qaStatus === 'approved') return { icon: CheckCircle2, color: 'text-success', label };
  if (data.qaStatus === 'manual_required') return { icon: ShieldAlert, color: 'text-warning', label };
  if (data.qaStatus === 'in_review') return { icon: TriangleAlert, color: 'text-warning', label };
  return { icon: Clock, color: 'text-muted-foreground', label };
}

export function QaResultSummary({ data, showManualApproval = false }: { data: QaResultData; showManualApproval?: boolean }) {
  const status = resultStatus(data, showManualApproval);
  return (
    <div className="grid grid-cols-2 gap-3 rounded-lg border border-border p-3 text-sm">
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="text-xs text-muted-foreground">Evento esperado</span>
        <span className="truncate font-medium">{data.lastQaResult?.expectedEvent ?? '—'}</span>
      </div>
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="text-xs text-muted-foreground">Estado</span>
        <span className="flex items-center gap-1.5 truncate font-medium">
          <status.icon className={`h-4 w-4 shrink-0 ${status.color}`} aria-hidden="true" />
          {status.label}
        </span>
      </div>
    </div>
  );
}

export function DiscoveryScreenshot({ data }: { data: QaResultData }) {
  if (!data.discoveryScreenshot) return null;
  return (
    <div className="flex flex-col gap-2">
      <span className={SECTION_TITLE}>Foto de referencia</span>
      <div className="overflow-hidden rounded-lg border border-border">
        <img
          src={`data:image/png;base64,${data.discoveryScreenshot.screenshot}`}
          alt="Elemento marcado al configurar este evento"
          className="w-full"
        />
      </div>
      <p className="text-xs text-muted-foreground">
        {data.discoveryScreenshot.source === 'manual'
          ? 'Capturada manualmente al marcar el elemento.'
          : 'Capturada automáticamente al encontrar el elemento.'}
      </p>
    </div>
  );
}

export function QaTextBlock({ title, text }: { title: string; text: string }) {
  return (
    <div className="flex flex-col gap-1">
      <span className={SECTION_TITLE}>{title}</span>
      <p className="rounded-lg border border-border p-3 text-sm">{text}</p>
    </div>
  );
}

export function CapturedData({ data }: { data: QaResultData }) {
  if (!data.lastQaResult) return null;
  const observed = data.lastQaResult.observedDataLayer;
  return (
    <div className="flex flex-col gap-2">
      <span className={SECTION_TITLE}>Datos capturados</span>
      {!observed || observed.length === 0 ? (
        <p className="rounded-lg border border-dashed border-border p-4 text-center text-sm text-muted-foreground">
          No se capturó ningún dato.
        </p>
      ) : (
        capturedEventData(observed).map((entries, index) => (
          <div key={index} className="flex flex-col divide-y divide-border overflow-hidden rounded-lg border border-border">
            {entries.map(([key, value]) => (
              <div key={key} className="flex items-center justify-between gap-3 p-3 text-sm">
                <span className="font-medium">{key}</span>
                <span className="text-xs text-muted-foreground">{formatCapturedValue(value)}</span>
              </div>
            ))}
          </div>
        ))
      )}
    </div>
  );
}
