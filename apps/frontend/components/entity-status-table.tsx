'use client';

import { Code2, MoreVertical, type LucideIcon } from 'lucide-react';
import { ENTITY_TYPE_ICON } from '../lib/entity-type';
import type { TagContext } from '../lib/tag-context';
import { formatDate } from '../lib/catalog-format';
import { Badge } from './ui/badge';
import { Checkbox } from './ui/checkbox';

export interface EntityStatusBadge {
  label: string;
  variant: 'default' | 'primary' | 'success' | 'warning' | 'destructive' | 'info';
  icon: LucideIcon;
}

function isCustomHtmlTag(context: TagContext): boolean {
  return (context.tag.entity.raw as { type?: string } | undefined)?.type === 'html';
}

/**
 * Tabla compartida entre Pendientes y Aprobación (plantilla-ui-pendientes.htm)
 * — solo tags o eventos como fila (nunca variables/triggers sueltos), click
 * abre el modal de detalle. Presentacional puro: el badge de Estado lo decide
 * quien la usa (`badgeFor`) — en Pendientes es el estado de QA, en Aprobación
 * el resultado de publicación ("Se publicará"/"Pausado") — la tabla no sabe
 * cuál es. La columna de checkbox (selección para el FAB "Ejecutar") solo
 * aparece si se pasa `selection` — Aprobación no la usa. `showRequestedAt`
 * (Pendientes, columna "Creado") y `showReviewedAt` (Aprobación, columna
 * "Revisado") son las únicas 2 fechas que existen en `PendingItem` — cuándo
 * se pidió QA y cuándo pasó, respectivamente; cada panel prende solo la que
 * le sirve. En la vista fusionada "Todos" (active-property-switcher.tsx)
 * cada `context` trae `propertyAlias` — la columna "Propiedad" aparece sola
 * cuando el dato está presente, sin un prop nuevo que lo declare aparte.
 */
export function EntityStatusTable({
  contexts,
  badgeFor,
  emptyMessage = 'No hay tags que coincidan con este filtro.',
  noBadgeMessage = 'Sin validaciones todavía',
  selection,
  showRequestedAt = false,
  showReviewedAt = false,
  onSelectContext,
}: {
  contexts: TagContext[];
  badgeFor: (context: TagContext) => EntityStatusBadge | null;
  emptyMessage?: string;
  noBadgeMessage?: string;
  selection?: {
    selectedIds: string[];
    onToggleSelect: (pendingItemId: string) => void;
    isEligible: (context: TagContext) => boolean;
  };
  showRequestedAt?: boolean;
  showReviewedAt?: boolean;
  onSelectContext: (context: TagContext) => void;
}) {
  const showProperty = contexts.some((context) => context.propertyAlias !== undefined);
  const columnCount =
    4 + (selection ? 1 : 0) + (showProperty ? 1 : 0) + (showRequestedAt ? 1 : 0) + (showReviewedAt ? 1 : 0);

  return (
    <div className="overflow-x-auto rounded-lg border border-border shadow-sm">
      <table className="w-full text-left text-sm">
        <thead className="bg-muted/50 text-muted-foreground">
          <tr>
            {selection && <th className="w-11 px-4 py-2.5" />}
            <th className="px-4 py-2.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Elemento</th>
            <th className="px-4 py-2.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Tipo</th>
            {showProperty && <th className="px-4 py-2.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Propiedad</th>}
            <th className="px-4 py-2.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Estado</th>
            {showRequestedAt && <th className="px-4 py-2.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Creado</th>}
            {showReviewedAt && <th className="px-4 py-2.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Revisado</th>}
            <th className="w-16 px-4 py-2.5 text-right text-xs font-medium uppercase tracking-wide">Acción</th>
          </tr>
        </thead>
        <tbody>
          {contexts.length === 0 && (
            <tr>
              <td colSpan={columnCount} className="px-4 py-8 text-center text-sm text-muted-foreground">
                {emptyMessage}
              </td>
            </tr>
          )}
          {contexts.map((context) => {
            const badge = badgeFor(context);
            const pendingItemId = context.tag.pendingItem?.id;
            const eligible = selection ? selection.isEligible(context) : false;
            const TypeIcon = isCustomHtmlTag(context) ? Code2 : ENTITY_TYPE_ICON['tag'];
            const rowKey = context.propertyAlias
              ? `${context.propertyAlias}:${context.tag.entity.entityId}`
              : context.tag.entity.entityId;

            return (
              <tr
                key={rowKey}
                data-testid={`entity-row-${rowKey}`}
                role="button"
                tabIndex={0}
                onClick={() => onSelectContext(context)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' || event.key === ' ') onSelectContext(context);
                }}
                className="cursor-pointer border-t border-border transition-colors hover:bg-muted/50"
              >
                {selection && (
                  <td className="px-4 py-3 text-center" onClick={(event) => event.stopPropagation()}>
                    <Checkbox
                      checked={pendingItemId ? selection.selectedIds.includes(pendingItemId) : false}
                      disabled={!eligible || !pendingItemId}
                      onCheckedChange={() => pendingItemId && selection.onToggleSelect(pendingItemId)}
                      aria-label={`Seleccionar ${context.tag.entity.name}`}
                      title={eligible ? undefined : 'No tiene validación pendiente'}
                    />
                  </td>
                )}
                <td className="px-4 py-3">
                  <div className="flex items-center gap-3">
                    <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-border bg-background text-muted-foreground">
                      <TypeIcon className="h-4 w-4" aria-hidden="true" />
                    </div>
                    <span className="font-medium">{context.tag.entity.name}</span>
                  </div>
                </td>
                <td className="px-4 py-3 text-xs text-muted-foreground">{isCustomHtmlTag(context) ? 'Custom HTML' : 'Tag'}</td>
                {showProperty && (
                  <td className="px-4 py-3 text-xs text-muted-foreground">{context.propertyAlias}</td>
                )}
                <td className="px-4 py-3">
                  {badge ? (
                    <Badge variant={badge.variant} className="w-28 justify-center">
                      <badge.icon className="mr-1 h-3 w-3" aria-hidden="true" />
                      {badge.label}
                    </Badge>
                  ) : (
                    <span className="text-xs text-muted-foreground">{noBadgeMessage}</span>
                  )}
                </td>
                {showRequestedAt && (
                  <td className="px-4 py-3 text-xs text-muted-foreground">
                    {context.tag.pendingItem ? formatDate(context.tag.pendingItem.requestedAt) : '—'}
                  </td>
                )}
                {showReviewedAt && (
                  <td className="px-4 py-3 text-xs text-muted-foreground">
                    {context.tag.pendingItem?.reviewedAt ? formatDate(context.tag.pendingItem.reviewedAt) : '—'}
                  </td>
                )}
                <td className="px-4 py-3 text-right">
                  <MoreVertical className="ml-auto h-4 w-4 text-muted-foreground" aria-hidden="true" />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
