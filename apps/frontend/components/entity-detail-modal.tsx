'use client';

import { useState } from 'react';
import { CheckCircle2, Code2, Copy, FlaskConical } from 'lucide-react';
import { ENTITY_TYPE_ICON } from '../lib/entity-type';
import { describeTriggerCondition } from '../lib/trigger-condition';
import type { ContextParameter, TagContext } from '../lib/tag-context';
import { cn } from '../lib/utils';
import { Badge } from './ui/badge';
import { Button } from './ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from './ui/dialog';
import type { EntityStatusBadge } from './entity-status-table';

function customHtmlSource(raw: unknown): string | null {
  const record = raw as { type?: string; parameter?: Array<{ key?: string; value?: string }> } | undefined;
  if (record?.type !== 'html') return null;
  return record.parameter?.find((param) => param.key === 'html')?.value ?? null;
}

/**
 * El ID de seguimiento del tag (Measurement ID de GA4, Pixel ID de
 * Meta/TikTok, ID de conversión de Google Ads) es una configuración del tag,
 * NUNCA un parámetro de evento — GTM lo separa así en su propia UI. Se
 * detecta por la clave real que usa cada plataforma y se muestra aparte,
 * para no mezclarlo con los "Event Parameters" reales del tag.
 */
const TRACKING_ID_LABEL: Record<string, string> = {
  measurementIdOverride: 'ID de medición',
  measurementId: 'ID de medición',
  pixelId: 'Pixel ID',
  pixel_id: 'Pixel ID',
  conversionId: 'ID de conversión (Google Ads)',
  conversion_id: 'ID de conversión (Google Ads)',
};

function splitTrackingId(parameters: ContextParameter[]): {
  trackingId: ContextParameter | null;
  eventParameters: ContextParameter[];
} {
  const trackingId = parameters.find((parameter) => parameter.key in TRACKING_ID_LABEL) ?? null;
  return {
    trackingId,
    eventParameters: trackingId ? parameters.filter((parameter) => parameter !== trackingId) : parameters,
  };
}

function TriggerCard({ trigger }: { trigger: TagContext['triggers'][number] }) {
  const condition = describeTriggerCondition(trigger.entity.raw);

  return (
    <div className="rounded-xl border border-border bg-card p-4 shadow-sm">
      <div className="mb-3 truncate border-b border-dashed border-border pb-3 font-mono text-sm font-semibold">
        {trigger.entity.name}
      </div>
      {condition ? (
        <div className="flex flex-col gap-1.5 text-xs">
          <span className="font-semibold text-muted-foreground">Variable</span>
          <div className="truncate rounded-lg border border-border bg-background px-3 py-2 font-mono">{condition.variable}</div>
          <span className="font-semibold text-muted-foreground">{condition.operatorLabel}</span>
          <div className="truncate rounded-lg border border-border bg-background px-3 py-2 font-mono">&quot;{condition.value}&quot;</div>
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">Sin condición configurada.</p>
      )}
    </div>
  );
}

function CodeEditorMockup({ source }: { source: string }) {
  const [copied, setCopied] = useState(false);

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(source);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Sin permiso de portapapeles en el navegador — no rompe el modal, solo no copia.
    }
  }

  return (
    <div className="overflow-hidden rounded-xl border border-border shadow-sm">
      <div className="flex items-center justify-between border-b border-border bg-muted/50 px-4 py-2.5">
        <div className="flex gap-2">
          <span className="h-3 w-3 rounded-full bg-destructive" />
          <span className="h-3 w-3 rounded-full bg-warning" />
          <span className="h-3 w-3 rounded-full bg-success" />
        </div>
        <button
          type="button"
          onClick={handleCopy}
          title="Copiar código"
          aria-label={copied ? 'Código copiado' : 'Copiar código'}
          className="rounded-md p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        >
          {copied ? <CheckCircle2 className="h-3.5 w-3.5 text-success" aria-hidden="true" /> : <Copy className="h-3.5 w-3.5" aria-hidden="true" />}
        </button>
      </div>
      <pre className="max-h-56 overflow-auto bg-card p-4 font-mono text-xs leading-relaxed text-foreground">
        <code>{source}</code>
      </pre>
    </div>
  );
}

/**
 * Modal de detalle del tag (plantilla-ui-pendientes.htm, "Modal 1") — layout
 * split como GTM: panel principal con Parámetros (o Código fuente si es
 * Custom HTML) + ID de medición/Pixel ID separado (nunca es un parámetro de
 * evento) — las variables usadas ya se ven resaltadas dentro del valor del
 * parámetro (`{{Variable}}`), sin una sección aparte que repita lo mismo —
 * y panel lateral con el/los trigger(s) y "Ver evidencia". Todo sale de
 * `TagContext` (lib/tag-context.ts) — nunca asume que una variable/trigger
 * pertenece a un único tag, cada contexto ya trae SU composición resuelta.
 *
 * Compartido entre Pendientes y Aprobación: el badge de "Estado y trigger"
 * es una prop (`badge`), no algo que el modal calcule — en Pendientes es el
 * estado de QA, en Aprobación el resultado de publicación ("Se
 * publicará"/"Pausado", lib/publish-outcome.ts). El modal no sabe cuál es.
 */
export function EntityDetailModal({
  context,
  badge,
  onOpenChange,
  onOpenEvidence,
}: {
  context: TagContext | null;
  badge: EntityStatusBadge | null;
  onOpenChange: (open: boolean) => void;
  onOpenEvidence: () => void;
}) {
  const htmlSource = context ? customHtmlSource(context.tag.entity.raw) : null;
  const TagIcon = htmlSource !== null ? Code2 : ENTITY_TYPE_ICON['tag'];
  const hasPendingItem = Boolean(context?.tag.pendingItem);
  const { trackingId, eventParameters } = context ? splitTrackingId(context.parameters) : { trackingId: null, eventParameters: [] };

  return (
    <Dialog open={context !== null} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[85vh] max-w-[950px] flex-col overflow-hidden p-0">
        {context && (
          <>
            <DialogDescription className="sr-only">
              Detalle del tag {context.tag.entity.name}: parámetros, trigger y estado.
            </DialogDescription>
            <div className="flex shrink-0 items-center gap-3 border-b border-border p-5">
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground">
                <TagIcon className="h-5 w-5" aria-hidden="true" />
              </span>
              <DialogTitle className="truncate">{context.tag.entity.name}</DialogTitle>
            </div>

            <div className="flex flex-1 overflow-hidden">
              <div className="flex-1 overflow-y-auto p-6">
                {trackingId && (
                  <div className="mb-6 flex flex-col gap-2">
                    <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                      {TRACKING_ID_LABEL[trackingId.key]}
                    </div>
                    <div
                      className={cn(
                        'truncate rounded-xl border border-border px-4 py-3 font-mono text-sm font-semibold',
                        trackingId.kind === 'template' && 'text-primary'
                      )}
                    >
                      {trackingId.value}
                    </div>
                  </div>
                )}

                {htmlSource !== null ? (
                  <>
                    <div className="mb-4 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Código fuente</div>
                    <CodeEditorMockup source={htmlSource} />
                  </>
                ) : (
                  <>
                    <div className="mb-4 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Parámetros</div>
                    {eventParameters.length === 0 ? (
                      <p className="rounded-xl border border-dashed border-border p-6 text-center text-sm text-muted-foreground">
                        Sin parámetros configurados.
                      </p>
                    ) : (
                      <div className="flex flex-col overflow-hidden rounded-xl border border-border">
                        {eventParameters.map((parameter) => (
                          <div
                            key={`${parameter.key}-${parameter.value}`}
                            className="grid grid-cols-[minmax(0,160px)_1fr] gap-3 border-b border-border px-5 py-3.5 last:border-b-0"
                          >
                            <span className="truncate text-xs font-medium text-muted-foreground">{parameter.key}</span>
                            <span
                              className={cn(
                                'truncate font-mono text-xs font-semibold',
                                parameter.kind === 'template' && 'text-primary'
                              )}
                            >
                              {parameter.value}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </>
                )}
              </div>

              <div className="flex w-80 shrink-0 flex-col gap-4 overflow-y-auto border-l border-border p-5">
                <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Estado y trigger</div>
                {badge && (
                  <Badge variant={badge.variant} className="w-fit">
                    <badge.icon className="mr-1 h-3 w-3" aria-hidden="true" />
                    {badge.label}
                  </Badge>
                )}
                {context.triggers.length === 0 ? (
                  <p className="text-xs text-muted-foreground">Sin trigger asociado.</p>
                ) : (
                  context.triggers.map((trigger) => <TriggerCard key={trigger.entity.entityId} trigger={trigger} />)
                )}

                <Button
                  variant="outline"
                  onClick={onOpenEvidence}
                  disabled={!hasPendingItem}
                  title={hasPendingItem ? undefined : 'Todavía no hay una validación'}
                  className="mt-auto w-full border-transparent bg-foreground text-background hover:bg-foreground/90"
                >
                  <FlaskConical className="h-4 w-4" aria-hidden="true" />
                  Ver evidencia
                </Button>
              </div>
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
