'use client';

import { Suspense, useEffect, useState } from 'react';
import { Inbox, Link2 } from 'lucide-react';
import { useActiveProperties } from '../hooks/use-active-properties';
import { useActiveWorkspace } from '../hooks/use-active-workspace';
import { usePendingItems } from '../hooks/use-pending-items';
import { useWorkspaceDiff } from '../hooks/use-approval';
import { useMyPropertyRole } from '../hooks/use-my-property-role';
import { buildTagContexts, type ApprovalGroupRow, type TagContext } from '../lib/tag-context';
import { entityKey } from '../lib/entity-type';
import type { PendingItem, WorkspaceDiff } from '../lib/types';
import { ListSkeleton, PageContainer, PageHeader, PageNotice, PageSkeleton, PageToolbar } from './page-layout';
import { ErrorState } from './error-state';
import { EmptyState } from './empty-state';
import {
  PendingFilterChips,
  filterContexts,
  isContextQaEligible,
  pendingRowBadge,
  type PendingFilterValue,
} from './pending-filter-chips';
import { EntityStatusTable } from './entity-status-table';
import { EntityDetailModal } from './entity-detail-modal';
import { EntityEvidenceDialog } from './entity-evidence-dialog';
import { EntityDebugviewDialog } from './entity-debugview-dialog';
import { PendingExecuteFab } from './pending-execute-fab';
import { WorkspaceSwitcher } from './workspace-switcher';
import { ActivePropertySwitcher, ALL_PROPERTIES } from './active-property-switcher';

type ModalStep = 'tag' | 'evidence' | 'debug' | null;

/**
 * Las filas candidatas para `buildTagContexts` salen de TODO el workspace (no
 * solo de `items`) — desde la Fase 2 (`gtm_register_pending_item` resuelve el
 * contexto y registra SOLO el pending item del tag, nunca el de sus
 * triggers/variables), un trigger o variable real casi nunca tiene su propio
 * pending item, así que si las filas salieran solo de `items` esas piezas
 * nunca aparecerían dentro de la tarjeta del tag (composición vacía). Cada
 * entidad del workspace se empareja con SU pending item si existe; uno cuyo
 * entity ya no está en el workspace (borrado) se agrega como fila sintética
 * aparte, para no perderlo. Solo se listan los TAGS con pending item propio —
 * un tag sin nada pendiente no es "pendiente" — nunca variables/triggers
 * sueltos como cabecera. Extraída para poder
 * correr una vez por propiedad en la vista fusionada "Todos".
 */
function computeContexts(items: PendingItem[] | undefined, diff: WorkspaceDiff | undefined): TagContext[] {
  if (!diff) return [];
  // Por tipo y número: un trigger con el mismo número que un tag no se lleva su pendiente.
  const pendingByEntity = new Map((items ?? []).map((item) => [entityKey(item), item]));
  const workspaceEntities = [...diff.workspace.tags, ...diff.workspace.triggers, ...diff.workspace.variables];
  const workspaceKeys = new Set(workspaceEntities.map(entityKey));
  const rows: ApprovalGroupRow[] = [
    ...workspaceEntities.map((entity) => ({ entity, pendingItem: pendingByEntity.get(entityKey(entity)) })),
    ...(items ?? [])
      .filter((item) => !workspaceKeys.has(entityKey(item)))
      .map((item) => ({
        entity: { entityType: item.entityType, entityId: item.entityId, name: item.entityName, raw: {} },
        pendingItem: item,
      })),
  ];
  const { contexts: allContexts } = buildTagContexts(rows);
  return allContexts.filter((context) => context.tag.pendingItem !== undefined);
}

export function PendingPanel() {
  return (
    <Suspense fallback={null}>
      <PendingPanelInner />
    </Suspense>
  );
}

function PendingPanelInner() {
  const {
    properties,
    activeAliases,
    isLoading: isLoadingProperty,
    isError: isErrorProperty,
    error: propertyError,
    refetch: refetchProperty,
  } = useActiveProperties();
  const [viewedAlias, setViewedAlias] = useState<string | null>(null);
  const isAllMode = viewedAlias === ALL_PROPERTIES && activeAliases.length > 1;
  const activeAlias = (viewedAlias && activeAliases.includes(viewedAlias) ? viewedAlias : activeAliases[0]) ?? null;
  const { workspaces, activeWorkspaceId, setActiveWorkspaceId } = useActiveWorkspace(activeAlias);
  const {
    data: items,
    isLoading: isLoadingItems,
    isError,
    error,
    refetch,
  } = usePendingItems(activeAlias, activeWorkspaceId);
  const { data: diff, isError: isDiffError, refetch: refetchDiff } = useWorkspaceDiff(activeAlias, activeWorkspaceId);
  const { hasAtLeast: myRoleAtLeast } = useMyPropertyRole(activeAlias);

  // Vista "Todos" (ver approval-panel.tsx, mismo criterio): fusiona la 2da
  // propiedad activa, solo lectura, cada una con SU workspace activo por
  // defecto (sin override de `?workspace=`).
  const secondaryAlias = isAllMode ? (activeAliases.find((alias) => alias !== activeAlias) ?? null) : null;
  const secondaryWorkspaceId = secondaryAlias
    ? (properties.find((property) => property.alias === secondaryAlias)?.activeWorkspaceId ?? null)
    : null;
  const { data: itemsB } = usePendingItems(secondaryAlias, secondaryWorkspaceId);
  const { data: diffB } = useWorkspaceDiff(secondaryAlias, secondaryWorkspaceId);

  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  // Lo marcado pertenece a una propiedad y un workspace.
  useEffect(() => setSelectedIds([]), [activeAlias, activeWorkspaceId]);
  const [modalStep, setModalStep] = useState<ModalStep>(null);
  const [activeContext, setActiveContext] = useState<TagContext | null>(null);
  const [filter, setFilter] = useState<PendingFilterValue>('all');

  const primaryContexts = computeContexts(items, diff);
  const secondary =
    isAllMode && secondaryAlias && diffB && activeAlias
      ? { alias: secondaryAlias, contexts: computeContexts(itemsB, diffB) }
      : null;
  const contexts = secondary
    ? [
        ...primaryContexts.map((context) => ({ ...context, propertyAlias: activeAlias as string })),
        ...secondary.contexts.map((context) => ({ ...context, propertyAlias: secondary.alias })),
      ]
    : primaryContexts;

  function openTagModal(context: TagContext) {
    setActiveContext(context);
    setModalStep('tag');
  }

  function closeAll() {
    setModalStep(null);
    setActiveContext(null);
  }

  function toggleSelect(pendingItemId: string) {
    setSelectedIds((prev) => (prev.includes(pendingItemId) ? prev.filter((id) => id !== pendingItemId) : [...prev, pendingItemId]));
  }

  const activePendingItemId = activeContext?.tag.pendingItem?.id ?? null;

  if (isLoadingProperty) {
    return <PageSkeleton rows={2} />;
  }

  if (isErrorProperty) {
    return (
      <PageContainer>
        <PageHeader title="Pendientes" />
        <ErrorState
          message={propertyError instanceof Error ? propertyError.message : 'No se pudieron cargar las propiedades.'}
          onRetry={() => refetchProperty()}
        />
      </PageContainer>
    );
  }

  if (!activeAlias) {
    return (
      <PageContainer>
        <PageHeader title="Pendientes" />
        <EmptyState icon={Link2} message="Conecta una propiedad de GTM para ver su workspace." />
      </PageContainer>
    );
  }

  return (
    <PageContainer id="pending-panel" testId="pending-panel">
      <PageHeader title="Pendientes" />
      <PageToolbar
        start={
          <>
            <ActivePropertySwitcher
              activeAliases={activeAliases}
              selected={isAllMode ? ALL_PROPERTIES : (activeAlias ?? '')}
              onChange={setViewedAlias}
              allowAll
            />
            {!isAllMode && (
              <WorkspaceSwitcher workspaces={workspaces} activeWorkspaceId={activeWorkspaceId} onChange={setActiveWorkspaceId} />
            )}
          </>
        }
        end={contexts.length > 0 ? <PendingFilterChips contexts={contexts} value={filter} onChange={setFilter} /> : undefined}
      />

      {isAllMode && (
        <PageNotice>Vista de solo lectura con las propiedades activas. Elige una propiedad puntual para ejecutar QA.</PageNotice>
      )}

      {/* Sin el diff no se puede armar la lista: sin esto quedaba cargando para siempre. */}
      {!diff && isDiffError && !isError && (
        <ErrorState
          message="No se pudieron leer los cambios en GTM, así que no se puede mostrar el detalle."
          onRetry={() => void refetchDiff()}
        />
      )}

      {!isLoadingItems && !diff && !isDiffError && !isError && !!items?.length && (
        <div className="flex flex-col gap-2">
          <p role="status" className="text-sm text-muted-foreground">
            Leyendo los detalles en GTM. Puede tardar un momento.
          </p>
          <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border">
            {items.map((item) => (
              <li key={item.id} className="break-words px-4 py-3 text-sm text-foreground">
                {item.entityName}
              </li>
            ))}
          </ul>
        </div>
      )}

      {(isLoadingItems || (!diff && !items?.length)) && !isError && !isDiffError && <ListSkeleton />}

      {isError && (
        <ErrorState message={error instanceof Error ? error.message : 'No se pudo cargar el workspace.'} onRetry={() => refetch()} />
      )}

      {!isLoadingItems && diff && !isError && contexts.length === 0 && (
        <EmptyState icon={Inbox} message="No hay nada pendiente en este workspace." />
      )}

      {!isLoadingItems && diff && !isError && contexts.length > 0 && (
        <EntityStatusTable
          contexts={filterContexts(contexts, filter)}
          badgeFor={pendingRowBadge}
          selection={isAllMode ? undefined : { selectedIds, onToggleSelect: toggleSelect, isEligible: isContextQaEligible }}
          showRequestedAt
          onSelectContext={openTagModal}
        />
      )}

      <EntityDetailModal
        context={modalStep === 'tag' ? activeContext : null}
        badge={activeContext ? pendingRowBadge(activeContext) : null}
        onOpenChange={(open) => !open && closeAll()}
        onOpenEvidence={() => setModalStep('evidence')}
      />
      <EntityEvidenceDialog
        pendingItemId={modalStep === 'evidence' ? activePendingItemId : null}
        propertyAlias={activeContext?.propertyAlias ?? activeAlias}
        onOpenChange={(open) => !open && closeAll()}
        onBack={() => setModalStep('tag')}
        onOpenDebugView={() => setModalStep('debug')}
      />
      <EntityDebugviewDialog
        pendingItemId={modalStep === 'debug' ? activePendingItemId : null}
        onOpenChange={(open) => !open && closeAll()}
        onBack={() => setModalStep('evidence')}
      />

      {!isAllMode && !isLoadingItems && diff && !isError && contexts.length > 0 && (
        <PendingExecuteFab
          propertyAlias={activeAlias}
          workspaceId={activeWorkspaceId}
          selectedIds={selectedIds}
          contexts={contexts}
          canRun={myRoleAtLeast('editor')}
        />
      )}
    </PageContainer>
  );
}
