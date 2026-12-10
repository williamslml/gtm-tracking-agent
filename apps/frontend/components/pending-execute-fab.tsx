'use client';

import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { CheckCircle2, Loader2, PlayCircle } from 'lucide-react';
import { useRunQa } from '../hooks/use-pending-items';
import { isContextQaEligible } from './pending-filter-chips';
import type { TagContext } from '../lib/tag-context';
import { Badge } from './ui/badge';
import { Button } from './ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from './ui/dialog';

/**
 * FAB "Ejecutar" (plantilla-ui-pendientes.htm) — corre QA sobre lo
 * seleccionado por checkbox en la tabla, o sobre todo lo elegible si no hay
 * selección (mismo comportamiento por defecto que ya tenía "Correr QA").
 * El estado de carga/éxito es el REAL de la mutation, no un timeout fijo
 * como en la plantilla — un error real se avisa por toast, nunca se finge éxito.
 */
export function PendingExecuteFab({
  propertyAlias,
  workspaceId,
  selectedIds,
  contexts,
  canRun,
}: {
  propertyAlias: string | null;
  workspaceId: string | null;
  selectedIds: string[];
  contexts: TagContext[];
  canRun: boolean;
}) {
  const [open, setOpen] = useState(false);
  const runQa = useRunQa(propertyAlias, workspaceId);

  const eligibleContexts = contexts.filter(isContextQaEligible);
  const targetContexts =
    selectedIds.length > 0
      ? eligibleContexts.filter((context) => context.tag.pendingItem && selectedIds.includes(context.tag.pendingItem.id))
      : eligibleContexts;

  useEffect(() => {
    if (!runQa.isSuccess || !open) return;
    const timeout = setTimeout(() => {
      setOpen(false);
      runQa.reset();
    }, 1200);
    return () => clearTimeout(timeout);
  }, [runQa.isSuccess, open, runQa]);

  function handleOpen() {
    if (targetContexts.length === 0) {
      toast.info('No hay ningún tag pendiente de validar en este workspace.');
      return;
    }
    runQa.reset();
    setOpen(true);
  }

  function handleConfirm() {
    runQa.mutate(selectedIds.length > 0 ? selectedIds : undefined, {
      onError: (error) => toast.error(error instanceof Error ? error.message : 'No se pudieron validar los tags seleccionados.'),
    });
  }

  return (
    <>
      <Button
        onClick={handleOpen}
        disabled={!canRun}
        title={canRun ? undefined : 'Necesitas ser editor, aprobador o administrador de esta propiedad.'}
        className="fixed bottom-9 right-8 h-auto gap-2 rounded-full px-5 py-3 shadow-lg sm:right-12"
      >
        <PlayCircle className="h-4 w-4" aria-hidden="true" />
        Validar
      </Button>

      <Dialog open={open} onOpenChange={(next) => !runQa.isPending && setOpen(next)}>
        <DialogContent className="max-w-md">
          <DialogDescription className="sr-only">
            Confirma qué tags se van a validar antes de disparar el ciclo real de QA.
          </DialogDescription>
          {!runQa.isPending && !runQa.isSuccess && (
            <>
              <DialogHeader icon={PlayCircle} variant="neutral">
                <DialogTitle>Confirmar ejecución</DialogTitle>
              </DialogHeader>
              <p className="mb-3 text-sm text-muted-foreground">
                Se va a validar {targetContexts.length === 1 ? 'el siguiente tag' : `los siguientes ${targetContexts.length} tags`}:
              </p>
              <div className="flex max-h-52 flex-col divide-y divide-border overflow-y-auto overflow-x-hidden rounded-lg border border-border">
                {targetContexts.map((context) => (
                  <div key={context.tag.entity.entityId} className="flex items-center justify-between gap-3 p-3 text-sm">
                    <span className="min-w-0 truncate font-medium">{context.tag.entity.name}</span>
                    <Badge>Tag</Badge>
                  </div>
                ))}
              </div>
              <div className="mt-4 flex justify-end">
                <Button size="sm" onClick={handleConfirm}>
                  Confirmar
                </Button>
              </div>
            </>
          )}

          {(runQa.isPending || runQa.isSuccess) && (
            <div className="flex flex-col items-center gap-4 px-4 py-8 text-center">
              <div
                className={
                  runQa.isSuccess
                    ? 'flex h-16 w-16 items-center justify-center rounded-full bg-success-subtle text-success-subtle-foreground'
                    : 'flex h-16 w-16 items-center justify-center rounded-full bg-muted text-muted-foreground'
                }
              >
                {runQa.isSuccess ? (
                  <CheckCircle2 className="h-7 w-7" aria-hidden="true" />
                ) : (
                  <Loader2 className="h-7 w-7 animate-spin" aria-hidden="true" />
                )}
              </div>
              <div>
                <p className="text-sm font-semibold">{runQa.isSuccess ? '¡Listo!' : 'Procesando información…'}</p>
                <p className="text-xs text-muted-foreground">
                  {runQa.isSuccess ? 'Los tags seleccionados se están validando.' : 'Ejecutando la validación de los tags seleccionados.'}
                </p>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
