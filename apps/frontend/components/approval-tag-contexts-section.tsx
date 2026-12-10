'use client';

/**
 * Tabla de tags de un bucket de Aprobación y la lista de otros cambios del lote debajo.
 */
import { CheckCircle2, CircleMinus, PauseCircle, Pencil, type LucideIcon } from 'lucide-react';
import { bucketStateLabel, entityStateLabel, isPausedTag, type ApprovalTab } from '../lib/publish-outcome';
import { type OrphanEntry, type TagContext } from '../lib/tag-context';
import { ENTITY_TYPE_ICON, entityKey } from '../lib/entity-type';
import { Badge } from './ui/badge';
import { EntityStatusTable, type EntityStatusBadge } from './entity-status-table';
import type { GtmEntity } from '../lib/types';

/** Icono por estado — el texto/color vienen de lib/publish-outcome.ts (única fuente, compartida con el popup de publicar). */
const TAB_ICON: Record<ApprovalTab, LucideIcon> = { added: CheckCircle2, modified: Pencil, removed: CircleMinus };

export function tagStateBadge(entity: GtmEntity, tab: ApprovalTab): EntityStatusBadge {
  const state = entityStateLabel(entity, tab);
  return { ...state, icon: isPausedTag(entity) ? PauseCircle : TAB_ICON[tab] };
}

export function orphanStateBadge(tab: ApprovalTab): EntityStatusBadge {
  return { ...bucketStateLabel(tab), icon: TAB_ICON[tab] };
}

/** Fila compacta de "Otros cambios en este lote": huérfana real o referencia quitada de un tag. Sin detalle propio (no hay Parámetros/Trigger que mostrarle a una pieza suelta) — el `detail` explica cuál de los dos casos es. Nunca Pausado: GTM no tiene forma de pausar un trigger/variable, el badge es siempre el del bucket. `propertyAlias` solo llega en la vista fusionada "Todos". */
function OrphanRow({
  entity,
  detail,
  badge,
  propertyAlias,
}: {
  entity: GtmEntity;
  detail: string;
  badge: EntityStatusBadge;
  propertyAlias?: string;
}) {
  const TypeIcon = ENTITY_TYPE_ICON[entity.entityType];
  return (
    <div className="flex items-center justify-between gap-2.5 rounded-lg border border-border bg-card px-3 py-2">
      <div className="flex min-w-0 items-center gap-2.5">
        <div className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-muted">
          <TypeIcon className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
        </div>
        <div className="flex min-w-0 flex-col">
          <span className="truncate text-sm font-medium">{entity.name}</span>
          <span className="text-xs text-muted-foreground">
            {propertyAlias ? `${propertyAlias} · ${detail}` : detail}
          </span>
        </div>
      </div>
      <Badge variant={badge.variant} className="w-28 justify-center">
        <badge.icon className="mr-1 h-3 w-3" aria-hidden="true" />
        {badge.label}
      </Badge>
    </div>
  );
}

/** Fila de Aprobación elegible para el checkbox: los tags sin pending item (legado/adoptado, sin la columna checkbox en la tabla) y los del bucket Eliminados (no se puede excluir una baja de la publicación) quedan deshabilitados. */
export function isApprovalRowEligible(context: TagContext): boolean {
  return context.tag.pendingItem !== undefined && (context.bucket ?? 'added') !== 'removed';
}

/** Tabla de tags del bucket (Agregados/Modificados/Eliminados) + "Otros cambios en este lote" debajo: huérfanas reales y referencias quitadas de un tag — una pieza con dueño intacto nunca se muestra suelta acá. */
export function TagContextsSection({
  contexts,
  otherChanges,
  tab,
  emptyMessage,
  onSelectContext,
  selection,
}: {
  contexts: TagContext[];
  otherChanges: OrphanEntry[];
  tab: ApprovalTab;
  emptyMessage: string;
  onSelectContext: (context: TagContext) => void;
  selection?: {
    selectedIds: string[];
    onToggleSelect: (pendingItemId: string) => void;
    isEligible: (context: TagContext) => boolean;
  };
}) {
  return (
    <div className="flex flex-col gap-3">
      {(contexts.length > 0 || otherChanges.length === 0) && (
        <EntityStatusTable
          contexts={contexts}
          badgeFor={(context) => tagStateBadge(context.tag.entity, context.bucket ?? tab)}
          emptyMessage={emptyMessage}
          showReviewedAt
          onSelectContext={onSelectContext}
          selection={selection}
        />
      )}
      {otherChanges.length > 0 && (
        <div className="flex flex-col gap-2">
          <span className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
            Otros cambios en este lote
          </span>
          <div className="flex flex-col gap-2">
            {otherChanges.map(({ row, detail }) => (
              <OrphanRow
                key={`${row.propertyAlias ?? ''}:${row.bucket ?? tab}:${entityKey(row.entity)}`}
                entity={row.entity}
                detail={detail}
                badge={orphanStateBadge(row.bucket ?? tab)}
                propertyAlias={row.propertyAlias}
              />
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
