'use client';

/**
 * «Volver a validar» y «Corregir» sobre un evento publicado, fuera del
 * Catálogo (alertas y detalle de evento del Monitoreo). Solo se muestra si el
 * evento está en el Catálogo y la sesión es editor+ de la propiedad (el
 * backend lo exige igual).
 */
import { toast } from 'sonner';
import { RefreshCw, Wrench } from 'lucide-react';
import { useCorrectEvents, useValidateEvents } from '../hooks/use-catalog-validation';
import { useMyPropertyRole } from '../hooks/use-my-property-role';
import { lastValidationLabel } from '../lib/event-status';
import type { CatalogRow } from '../lib/types';
import { Button } from './ui/button';

export function EventValidationActions({ row, showLastValidation = false }: { row: CatalogRow; showLastValidation?: boolean }) {
  const { hasAtLeast } = useMyPropertyRole(row.propertyAlias);
  const validate = useValidateEvents();
  const correct = useCorrectEvents();
  const health = row.health;
  if (!health || row.status !== 'active') return null;

  return (
    <div className="flex flex-wrap items-center gap-2" onClick={(event) => event.stopPropagation()} onKeyDown={(event) => event.stopPropagation()}>
      {showLastValidation && <span className="text-xs text-muted-foreground">{lastValidationLabel(health)}</span>}
      {hasAtLeast('editor') && (
        <>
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
          {health.status !== 'pendiente' && (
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
        </>
      )}
    </div>
  );
}
