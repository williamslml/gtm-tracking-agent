'use client';

import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { CheckCircle2, FolderSync, Loader2 } from 'lucide-react';
import { useAdoptFolderEntity } from '../hooks/use-folder-sync';
import { Button } from './ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from './ui/dialog';
import type { DiscoveredEntity, FolderSyncResult } from '../lib/types';

function entityKey(entity: DiscoveredEntity): string {
  return `${entity.entityType}:${entity.entityId}`;
}

const ENTITY_TYPE_LABEL: Record<DiscoveredEntity['entityType'], string> = {
  tag: 'Tag',
  trigger: 'Trigger',
  variable: 'Variable',
};

/**
 * Resultado de "Sincronizar" (PLAN carpeta GTM Tracking Agent + Sincronizar) — la
 * limpieza de registros desactualizados ya pasó sola al hacer clic en
 * "Sincronizar" (`useFolderSync`, antes de abrir este diálogo); acá solo
 * queda decidir, fila por fila, qué de lo descubierto en la carpeta del
 * agente se trae a la web app (`gtm_adopt_entity`) — nunca en lote, cada
 * fila es una decisión propia.
 */
export function FolderSyncDialog({
  open,
  onOpenChange,
  propertyAlias,
  result,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  propertyAlias: string;
  result: FolderSyncResult | null;
}) {
  const adopt = useAdoptFolderEntity(propertyAlias);
  const [adoptedKeys, setAdoptedKeys] = useState<Set<string>>(new Set());
  // Una fila por vez no alcanza: con dos en curso, terminar la primera liberaba la segunda.
  const [pendingKeys, setPendingKeys] = useState<Set<string>>(new Set());
  useEffect(() => setAdoptedKeys(new Set()), [result]);

  if (!result) return null;
  const { removedCount, discovered } = result;

  async function handleAdopt(entity: DiscoveredEntity) {
    const key = entityKey(entity);
    if (pendingKeys.has(key)) return;
    setPendingKeys((prev) => new Set(prev).add(key));
    try {
      await adopt.mutateAsync({ entityType: entity.entityType, entityId: entity.entityId });
      setAdoptedKeys((prev) => new Set(prev).add(key));
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'No se pudo agregar. Inténtalo nuevamente.');
    } finally {
      setPendingKeys((prev) => {
        const next = new Set(prev);
        next.delete(key);
        return next;
      });
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader icon={FolderSync} variant="neutral">
          <DialogTitle>Sincronizar con GTM</DialogTitle>
        </DialogHeader>
        <DialogDescription className="sr-only">
          Entidades encontradas en la carpeta del agente en GTM, listas para adoptar una por una.
        </DialogDescription>

        {removedCount > 0 && (
          <p className="mb-3 text-sm text-muted-foreground">
            Se actualizaron {removedCount} {removedCount === 1 ? 'registro que ya no existía' : 'registros que ya no existían'} en GTM.
          </p>
        )}

        {discovered.length === 0 ? (
          <p className="rounded-xl border border-dashed border-border p-6 text-center text-sm text-muted-foreground">
            Todo lo de la carpeta del agente ya está sincronizado.
          </p>
        ) : (
          <div className="flex flex-col gap-2">
            <span className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
              En GTM, todavía sin agregar
            </span>
            <div className="flex max-h-72 flex-col divide-y divide-border overflow-y-auto rounded-lg border border-border">
              {discovered.map((entity) => {
                const key = entityKey(entity);
                const isAdopted = adoptedKeys.has(key);
                const isPendingRow = pendingKeys.has(key);
                return (
                  <div key={key} className="flex items-center justify-between gap-3 p-3 text-sm">
                    <div className="flex min-w-0 flex-col">
                      <span className="truncate font-medium">{entity.name}</span>
                      <span className="text-xs text-muted-foreground">{ENTITY_TYPE_LABEL[entity.entityType]}</span>
                    </div>
                    {isAdopted ? (
                      <span className="flex shrink-0 items-center gap-1.5 text-xs font-medium text-success">
                        <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                        Agregada
                      </span>
                    ) : (
                      <Button
                        variant="outline"
                        size="sm"
                        className="shrink-0"
                        disabled={isPendingRow}
                        aria-label={isPendingRow ? `Agregando ${entity.name}` : undefined}
                        onClick={() => handleAdopt(entity)}
                      >
                        {isPendingRow ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : 'Agregar'}
                      </Button>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
