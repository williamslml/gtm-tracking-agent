'use client';

import { useState } from 'react';
import { toast } from 'sonner';
import { Info, Link2 } from 'lucide-react';
import { useEventContracts } from '../hooks/use-event-contracts';
import { useMyPropertyRole } from '../hooks/use-my-property-role';
import { useUpdateParameterDescription } from '../hooks/use-catalog';
import { MECHANISM_LABEL } from './event-contract-dialog';
import { Button } from './ui/button';
import { Popover, PopoverContent, PopoverTrigger } from './ui/popover';
import { Textarea } from './ui/textarea';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from './ui/tooltip';
import type { CatalogParameter, CatalogRow, EventContract } from '../lib/types';

/** `qaEvidenceUrl` es `/api/pending-items/:id/qa-result` (ver src/catalog/reconcile.ts) — se necesita solo el id para reusar QaEvidenceDialog. */
export function extractPendingItemId(qaEvidenceUrl: string): string | null {
  return qaEvidenceUrl.match(/\/pending-items\/([^/]+)\/qa-result/)?.[1] ?? null;
}

/**
 * Contrato de evento cruzado que aplica a esta fila del catálogo (ARCHITECTURE.md
 * 12.2) — mismo eventName, y la propiedad de la fila participa como emisora o
 * receptora. `useEventContracts` ya devuelve ambas direcciones (src/gtm/contracts.ts).
 */
export function findContractForEvent(
  row: CatalogRow,
  contracts: EventContract[] | undefined
): EventContract | undefined {
  return contracts?.find(
    (contract) =>
      contract.eventName === row.eventName &&
      (contract.emitterProperty === row.propertyAlias || contract.receiverProperty === row.propertyAlias)
  );
}

function ContractInfo({ contract, propertyAlias }: { contract: EventContract; propertyAlias: string }) {
  return (
    <div className="flex items-start gap-2 text-sm text-primary">
      <Link2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
      <span>
        {contract.emitterProperty === propertyAlias ? (
          <>
            Envía este evento a <span className="font-medium">{contract.receiverProperty}</span>, vía{' '}
            {MECHANISM_LABEL[contract.mechanism]}.
          </>
        ) : (
          <>
            Recibe este evento desde <span className="font-medium">{contract.emitterProperty}</span>, vía{' '}
            {MECHANISM_LABEL[contract.mechanism]}.
          </>
        )}
      </span>
    </div>
  );
}

/**
 * Ícono ⓘ de cada parámetro — pedido explícito: pasar el mouse por encima
 * muestra la descripción al toque (Tooltip), y al hacer click se abre el
 * popup con la acción de agregar/corregir (Popover) — nunca se puede
 * borrar (no hay ningún botón/acción que mande `description: ''`, ver
 * src/catalog/update-parameter-description.ts). Tooltip y Popover anidados
 * sobre el mismo botón (ambos con `asChild`, se funden en un solo elemento
 * real) es un patrón soportado por Radix — el click cierra el tooltip solo.
 */
function ParameterInfo({ row, parameter }: { row: CatalogRow; parameter: CatalogParameter }) {
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(parameter.description ?? '');
  const { hasAtLeast } = useMyPropertyRole(row.propertyAlias);
  const canEdit = hasAtLeast('editor');
  const updateDescription = useUpdateParameterDescription(row.propertyAlias);

  function startEditing() {
    setDraft(parameter.description ?? '');
    setEditing(true);
  }

  function handleSave() {
    const description = draft.trim();
    if (!description) return;
    updateDescription.mutate(
      { id: row.id, name: parameter.name, description },
      {
        onSuccess: () => {
          toast.success('Descripción guardada.');
          setEditing(false);
        },
        onError: (error) => toast.error(error instanceof Error ? error.message : 'No se pudo guardar la descripción.'),
      }
    );
  }

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setEditing(false);
      }}
    >
      <Tooltip>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <button
              type="button"
              className="text-muted-foreground transition-colors hover:text-foreground"
              aria-label={`Qué es "${parameter.name}"`}
            >
              <Info className="h-3.5 w-3.5" />
            </button>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent>{parameter.description ?? 'Sin descripción disponible.'}</TooltipContent>
      </Tooltip>
      <PopoverContent className="w-64 p-3" align="end">
        {editing ? (
          <div className="flex flex-col gap-2">
            <Textarea
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              placeholder="Describe qué representa este parámetro…"
              rows={3}
              autoFocus
            />
            <div className="flex justify-end gap-2">
              <Button variant="ghost" size="sm" onClick={() => setEditing(false)}>
                Cancelar
              </Button>
              <Button size="sm" disabled={!draft.trim() || updateDescription.isPending} onClick={handleSave}>
                Guardar
              </Button>
            </div>
          </div>
        ) : (
          <div className="flex flex-col gap-2">
            <p className="text-sm">{parameter.description ?? 'Sin descripción disponible.'}</p>
            {canEdit && (
              <Button variant="outline" size="sm" className="self-start" onClick={startEditing}>
                {parameter.description ? 'Editar' : 'Agregar descripción'}
              </Button>
            )}
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}

/**
 * Cuerpo del detalle de un evento del catálogo — sin jerga técnica de GTM
 * (tipo de tag/trigger, sintaxis cruda de la condición), pensado para gente
 * no técnica (pedido explícito). Compartido tal cual entre
 * `history-detail-dialog.tsx` (segunda pantalla del popup de Historial) y
 * `catalog-detail-dialog.tsx`, para que ambos popups se vean idénticos —
 * cada uno arma su propio `DialogHeader` alrededor, según su contexto.
 */
export function CatalogEventDetail({ row }: { row: CatalogRow }) {
  const { data: contracts } = useEventContracts(row.propertyAlias);
  const contract = findContractForEvent(row, contracts);

  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-2 gap-3 rounded-lg border border-border p-3 text-sm">
        <div className="flex min-w-0 flex-col gap-0.5">
          <span className="text-xs text-muted-foreground">Propiedad</span>
          <span className="truncate font-medium">{row.propertyAlias}</span>
        </div>
        <div className="flex min-w-0 flex-col gap-0.5">
          <span className="text-xs text-muted-foreground">Tag</span>
          <span className="truncate font-medium">{row.tagName}</span>
        </div>
        <div className="flex min-w-0 flex-col gap-0.5">
          <span className="text-xs text-muted-foreground">Trigger</span>
          <span className="truncate font-medium">{row.triggerName}</span>
        </div>
        <div className="flex min-w-0 flex-col gap-0.5">
          <span className="text-xs text-muted-foreground">Se activa cuando</span>
          <span className="truncate font-medium">{row.triggerCondition}</span>
        </div>
      </div>

      {contract && <ContractInfo contract={contract} propertyAlias={row.propertyAlias} />}

      <div className="flex flex-col gap-2">
        <span className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Parámetros</span>
        {row.parameters.length === 0 ? (
          <p className="rounded-lg border border-dashed border-border p-4 text-center text-sm text-muted-foreground">
            No envía datos adicionales.
          </p>
        ) : (
          <TooltipProvider delayDuration={200}>
            <div className="flex flex-col divide-y divide-border overflow-hidden rounded-lg border border-border">
              {row.parameters.map((parameter, index) => (
                <div key={index} className="flex items-center justify-between gap-3 p-3 text-sm">
                  <span className="font-medium">{parameter.name}</span>
                  <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                    <span>{parameter.type}</span>
                    <ParameterInfo row={row} parameter={parameter} />
                  </div>
                </div>
              ))}
            </div>
          </TooltipProvider>
        )}
      </div>
    </div>
  );
}
