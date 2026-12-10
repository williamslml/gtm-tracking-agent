'use client';

/**
 * Bloque «Validación en el sitio» del detalle de un evento del Catálogo:
 * estado de una palabra, última validación, motivo y evidencia, frecuencia
 * propia y las acciones «Volver a validar» y «Corregir».
 */
import { toast } from 'sonner';
import { RefreshCw, Wrench } from 'lucide-react';
import { useCorrectEvents, useDiscardCorrection, useValidateEvents, useValidationHistory } from '../hooks/use-catalog-validation';
import { useMyPropertyRole } from '../hooks/use-my-property-role';
import { CHECKED_VIA_LABEL, lastValidationLabel } from '../lib/event-status';
import type { CatalogRow } from '../lib/types';
import { EventStatusBadge } from './event-status-badge';
import { EventValidationFrequency } from './validation-frequency-setting';
import { Button } from './ui/button';
import { Skeleton } from './ui/skeleton';

const TRIGGER_LABEL = { manual: 'Pedida a mano', scheduled: 'Automática', ga4_drop: 'Por una caída en GA4' } as const;
const OUTCOME_LABEL = { passed: 'Pasó', failed: 'Falló', unavailable: 'Sin resultado' } as const;

export function CatalogValidationSection({ row }: { row: CatalogRow }) {
  const health = row.health;
  const { hasAtLeast } = useMyPropertyRole(row.propertyAlias);
  const canEdit = hasAtLeast('editor');
  const validate = useValidateEvents();
  const correct = useCorrectEvents();
  const discard = useDiscardCorrection(row.propertyAlias);
  const history = useValidationHistory(health ? row.propertyAlias : null, health ? row.id : null);
  const last = history.data?.[0];

  if (!health) return null;

  return (
    <section aria-label="Validación en el sitio" className="flex flex-col gap-3 rounded-lg border border-border p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <EventStatusBadge status={health.status} />
          <span className="text-xs text-muted-foreground">{lastValidationLabel(health)}</span>
        </div>
        <div className="w-44">
          <EventValidationFrequency propertyAlias={row.propertyAlias} eventId={row.id} override={health.frequencyOverride} canEdit={canEdit} />
        </div>
      </div>

      {health.reason && (
        <p className={health.status === 'fallido' ? 'text-sm text-destructive' : 'text-sm text-muted-foreground'}>{health.reason}</p>
      )}
      {health.lastCheckedVia && <p className="text-xs text-muted-foreground">{CHECKED_VIA_LABEL[health.lastCheckedVia]}</p>}
      <p className="text-xs text-muted-foreground">
        La validación no envía datos a las plataformas ni formularios al sitio: los captura para revisarlos y los detiene.
      </p>

      {history.isLoading && <Skeleton className="h-12 w-full" />}
      {history.isError && (
        <p className="text-xs text-muted-foreground">
          No se pudo cargar la evidencia.{' '}
          <button type="button" className="font-medium text-primary underline-offset-4 hover:underline" onClick={() => history.refetch()}>
            Reintentar
          </button>
        </p>
      )}
      {last?.evidence && (
        <details className="text-xs text-muted-foreground">
          <summary className="cursor-pointer select-none font-medium text-foreground">Evidencia de la última validación</summary>
          <dl className="mt-2 flex flex-col gap-1.5">
            <div>
              <dt className="font-semibold uppercase tracking-wide">Página</dt>
              <dd className="break-all">{last.evidence.pageUrl}</dd>
            </div>
            <div>
              <dt className="font-semibold uppercase tracking-wide">Validación</dt>
              <dd>
                {TRIGGER_LABEL[last.trigger]}. {OUTCOME_LABEL[last.outcome]}.
              </dd>
            </div>
            {last.evidence.observedEvents.length > 0 && (
              <div>
                <dt className="font-semibold uppercase tracking-wide">Eventos vistos en el dataLayer</dt>
                <dd className="break-all">{last.evidence.observedEvents.join(', ')}</dd>
              </div>
            )}
            {last.evidence.platformHits.length > 0 && (
              <div>
                <dt className="font-semibold uppercase tracking-wide">Envíos a plataformas</dt>
                <dd className="break-all">
                  {last.evidence.platformHits.map((hit) => `${hit.platform}${hit.event ? ` (${hit.event})` : ''}`).join(', ')}
                </dd>
              </div>
            )}
            {(last.evidence.blockedSiteRequests?.length ?? 0) > 0 && (
              <div>
                <dt className="font-semibold uppercase tracking-wide">Envíos al sitio bloqueados</dt>
                <dd className="break-all">
                  {last.evidence.blockedSiteRequests!.map((request) => `${request.method} ${request.url}`).join(', ')}
                </dd>
              </div>
            )}
            {last.evidence.technicalDetail && (
              <div>
                <dt className="font-semibold uppercase tracking-wide">Detalle técnico</dt>
                <dd className="break-all font-mono">{last.evidence.technicalDetail}</dd>
              </div>
            )}
          </dl>
        </details>
      )}

      {canEdit && (
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={health.queued || validate.isPending}
            onClick={() =>
              validate.mutate([row], {
                onSuccess: () => toast.success('La validación quedó en cola.'),
                onError: (error) => toast.error(error instanceof Error ? error.message : 'No se pudo validar.'),
              })
            }
          >
            <RefreshCw className={health.queued ? 'h-3.5 w-3.5 animate-spin' : 'h-3.5 w-3.5'} aria-hidden="true" />
            {health.queued ? 'Validando…' : 'Volver a validar'}
          </Button>
          {health.status === 'pendiente' ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={discard.isPending}
              onClick={() =>
                discard.mutate(row.id, {
                  onError: (error) => toast.error(error instanceof Error ? error.message : 'No se pudo descartar la corrección.'),
                })
              }
            >
              Descartar corrección
            </Button>
          ) : (
            <Button
              type="button"
              size="sm"
              disabled={correct.isPending}
              onClick={() =>
                correct.mutate(
                  { propertyAlias: row.propertyAlias, ids: [row.id] },
                  { onError: (error) => toast.error(error instanceof Error ? error.message : 'No se pudo abrir la corrección.') }
                )
              }
            >
              <Wrench className="h-3.5 w-3.5" aria-hidden="true" />
              Corregir
            </Button>
          )}
        </div>
      )}
    </section>
  );
}
