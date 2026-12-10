'use client';

import { Suspense, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { CheckCircle2, Link2 } from 'lucide-react';
import { useActiveProperties } from '../hooks/use-active-properties';
import { useActiveWorkspace } from '../hooks/use-active-workspace';
import { usePendingItems } from '../hooks/use-pending-items';
import { useApprovePublish, useWorkspaceDiff } from '../hooks/use-approval';
import { useRejections } from '../hooks/use-rejections';
import { type TagContext } from '../lib/tag-context';
import { useMyPropertyRole } from '../hooks/use-my-property-role';
import { useSidebarBadgeCounts } from '../hooks/use-sidebar-badge-counts';
import { Button } from './ui/button';
import { PageContainer, PageHeader, PageNotice, PageSkeleton, PageToolbar } from './page-layout';
import { ErrorState } from './error-state';
import { EmptyState } from './empty-state';
import { type EntityStatusBadge } from './entity-status-table';
import { EntityDetailModal } from './entity-detail-modal';
import { EntityEvidenceDialog } from './entity-evidence-dialog';
import { EntityDebugviewDialog } from './entity-debugview-dialog';
import { ApprovalActionsFab } from './approval-actions-fab';
import { ApprovalFilterChips, type ApprovalFilterOption, type ApprovalFilterValue } from './approval-filter-chips';
import { PublishConfirmDialog } from './publish-confirm-dialog';
import { WorkspaceSwitcher } from './workspace-switcher';
import { EventContractDialog } from './event-contract-dialog';
import { ActivePropertySwitcher, ALL_PROPERTIES } from './active-property-switcher';
import { RecentRejectionsAside } from './approval-recent-rejections';
import { tagStateBadge, isApprovalRowEligible, TagContextsSection } from './approval-tag-contexts-section';
import { buildApprovalTabs } from '../lib/approval-buckets';
import { useViewedAlias } from '../lib/approval-scope';

type ModalStep = 'tag' | 'evidence' | 'debug' | null;

export function ApprovalPanel() {
  return (
    <Suspense fallback={null}>
      <ApprovalPanelInner />
    </Suspense>
  );
}

function ApprovalPanelInner() {
  const {
    properties,
    activeAliases,
    isLoading: isLoadingProperty,
    isError: isErrorProperty,
    error: propertyError,
    refetch: refetchProperty,
  } = useActiveProperties();
  // Compartida con el menú: el número de Aprobación cuenta lo mismo que esta pantalla muestra.
  const [viewedAlias, setViewedAlias] = useViewedAlias();
  const isAllMode = viewedAlias === ALL_PROPERTIES && activeAliases.length > 1;
  const activeAlias = (viewedAlias && activeAliases.includes(viewedAlias) ? viewedAlias : activeAliases[0]) ?? null;
  const { workspaces, activeWorkspaceId, setActiveWorkspaceId } = useActiveWorkspace(activeAlias);
  const {
    data: diff,
    isLoading: isLoadingDiff,
    isError,
    error,
    refetch,
  } = useWorkspaceDiff(activeAlias, activeWorkspaceId);
  const {
    data: pendingItems,
    isLoading: isLoadingPending,
    isError: isPendingError,
    refetch: refetchPending,
  } = usePendingItems(activeAlias, activeWorkspaceId);
  const { data: recentRejections } = useRejections(activeAlias);
  const approve = useApprovePublish(activeAlias, activeWorkspaceId);
  const { hasAtLeast: myRoleAtLeast } = useMyPropertyRole(activeAlias);
  const canApprove = myRoleAtLeast('approver');

  // Vista "Todos" (active-property-switcher.tsx): fusiona la 2da propiedad
  // activa además de `activeAlias` — solo lectura, cada una usa SU propio
  // workspace activo por defecto (sin override de `?workspace=`, que solo
  // tiene sentido mirando una propiedad puntual — ver WorkspaceSwitcher).
  // Misma fuente que el número del menú: así lo que falta en esta vista se
  // explica en vez de no coincidir (el menú suma todas las propiedades activas).
  const { approvalCountByAlias } = useSidebarBadgeCounts();
  const secondaryAlias = isAllMode ? (activeAliases.find((alias) => alias !== activeAlias) ?? null) : null;
  const secondaryWorkspaceId = secondaryAlias
    ? (properties.find((property) => property.alias === secondaryAlias)?.activeWorkspaceId ?? null)
    : null;
  const { data: diffB } = useWorkspaceDiff(secondaryAlias, secondaryWorkspaceId);
  const { data: pendingItemsB } = usePendingItems(secondaryAlias, secondaryWorkspaceId);
  const { data: recentRejectionsB } = useRejections(secondaryAlias);

  const [modalStep, setModalStep] = useState<ModalStep>(null);
  const [activeContext, setActiveContext] = useState<TagContext | null>(null);
  const [activeBadge, setActiveBadge] = useState<EntityStatusBadge | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [filter, setFilter] = useState<ApprovalFilterValue>('all');

  // Selección por checkbox para publicar/rechazar solo un subconjunto de la
  // cola (mismo patrón que Pendientes) — ids de pending items. Sin selección
  // publica/rechaza el workspace completo, comportamiento de siempre. Solo en
  // vista de una propiedad: "Todos" es solo lectura (no hay FAB).
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  // Lo marcado pertenece a una propiedad y un workspace.
  useEffect(() => setSelectedIds([]), [activeAlias, activeWorkspaceId]);

  useEffect(() => {
    if (approve.isSuccess) setSelectedIds([]);
  }, [approve.isSuccess]);

  function toggleSelect(pendingItemId: string) {
    setSelectedIds((prev) => (prev.includes(pendingItemId) ? prev.filter((id) => id !== pendingItemId) : [...prev, pendingItemId]));
  }

  const approvalSelection = isAllMode
    ? undefined
    : { selectedIds, onToggleSelect: toggleSelect, isEligible: isApprovalRowEligible };

  function openTagModal(context: TagContext, badge: EntityStatusBadge | null) {
    setActiveContext(context);
    setActiveBadge(badge);
    setModalStep('tag');
  }

  function closeAll() {
    setModalStep(null);
    setActiveContext(null);
    setActiveBadge(null);
  }

  const activePendingItemId = activeContext?.tag.pendingItem?.id ?? null;

  function handleApprove() {
    // El popup muestra su propia burbuja de procesando/éxito (mismo patrón que
    // el FAB "Ejecutar" de Pendientes) y se cierra solo — acá no se toca
    // `confirmOpen` ni se avisa por toast en el éxito, solo en el error real.
    // itemIds = selección por checkbox: sin selección publica el workspace
    // completo (ver src/approval/routes.ts — syncPauseState lo interpreta).
    approve.mutate({ itemIds: selectedIds.length > 0 ? selectedIds : undefined }, {
      onError: (error) => toast.error(error instanceof Error ? error.message : 'No se pudo publicar.'),
    });
  }

  if (isLoadingProperty) {
    return <PageSkeleton rows={2} />;
  }

  if (isErrorProperty) {
    return (
      <PageContainer>
        <PageHeader title="Aprobación" />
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
        <PageHeader title="Aprobación" />
        <EmptyState icon={Link2} message="Conecta una propiedad de GTM para ver su workspace." />
      </PageContainer>
    );
  }

  if (isError) {
    return (
      <PageContainer>
        <PageHeader title="Aprobación" />
        <ErrorState
          message={error instanceof Error ? error.message : 'No se pudieron cargar los cambios.'}
          onRetry={() => refetch()}
        />
      </PageContainer>
    );
  }

  if (isLoadingDiff || !diff || isLoadingPending) {
    return <PageSkeleton rows={3} />;
  }

  // Aprobación es una cola de publicación, no un diff:
  // de Agregados/Modificados solo entra lo listo para publicarse — un tag sin
  // pending item (rename/pausa/legado, nunca necesitó QA) o con QA aprobado y sin
  // rechazo humano. Los que quedan pending/in_review/rechazados se ven solo en Pendientes.
  if (isPendingError) {
    return (
      <PageContainer>
        <PageHeader title="Aprobación" />
        <ErrorState message="No se pudo saber qué está validado, así que no se muestra qué publicar." onRetry={() => refetchPending()} />
      </PageContainer>
    );
  }

  // Con "Todos" y la 2da propiedad ya cargada, se fusiona; mientras carga (o
  // fuera de "Todos") cada tab muestra solo `activeAlias` — nunca bloquea la
  // vista principal esperando a la propiedad secundaria.
  const secondary = isAllMode && secondaryAlias && diffB ? { alias: secondaryAlias, diff: diffB, pendingItems: pendingItemsB } : null;
  const { addedTab, modifiedTab, removedTab, allTab } = buildApprovalTabs({ alias: activeAlias, diff, pendingItems }, secondary);

  // Contadores reales de lo que se ve — no de entidades que pasaron el filtro
  // de QA pero después quedaron ocultas por tener dueño (ver TagContextsSection).
  const addedVisibleCount = addedTab.contexts.length + addedTab.otherChanges.length;
  const modifiedVisibleCount = modifiedTab.contexts.length + modifiedTab.otherChanges.length;
  const removedVisibleCount = removedTab.contexts.length + removedTab.otherChanges.length;

  const hasVisibleChanges = addedVisibleCount > 0 || modifiedVisibleCount > 0 || removedVisibleCount > 0;
  const defaultTab: ApprovalFilterValue = 'all';

  const filterOptions: ApprovalFilterOption[] = ([] as ApprovalFilterOption[]).concat(
    hasVisibleChanges
      ? {
          value: 'all',
          label: 'Todos',
          count: addedVisibleCount + modifiedVisibleCount + removedVisibleCount,
          variant: 'default',
        }
      : [],
    addedVisibleCount > 0
      ? {
          value: 'added',
          label: 'Agregados',
          count: addedVisibleCount,
          variant: 'success',
        }
      : [],
    modifiedVisibleCount > 0
      ? {
          value: 'modified',
          label: 'Modificados',
          count: modifiedVisibleCount,
          variant: 'warning',
        }
      : [],
    removedVisibleCount > 0
      ? {
          value: 'removed',
          label: 'Eliminados',
          count: removedVisibleCount,
          variant: 'destructive',
        }
      : []
  );
  // Si el filtro elegido ya no existe (ej. Eliminados quedó vacío al cambiar
  // de propiedad/workspace), cae a "Todos" — siempre presente mientras haya
  // algo visible, mismo criterio que PendingFilterChips.
  const activeFilter = filterOptions.some((option) => option.value === filter) ? filter : defaultTab;

  // En "Todos" se fusionan y ordenan por fecha — cada tarjeta ya trae su
  // propia `propertyAlias` (Rejection la incluye siempre, sin necesidad de marcarla acá).
  const mergedRejections = secondary
    ? [...(recentRejections ?? []), ...(recentRejectionsB ?? [])].sort((a, b) => b.rejectedAt.localeCompare(a.rejectedAt))
    : (recentRejections ?? []);

  const shownAliases = new Set([activeAlias, ...(isAllMode && secondaryAlias ? [secondaryAlias] : [])]);
  const otherPropertiesCount = activeAliases.length > 1
    ? Object.entries(approvalCountByAlias).reduce((sum, [alias, count]) => (shownAliases.has(alias) ? sum : sum + count), 0)
    : 0;

  return (
    <PageContainer id="approval-panel" testId="approval-panel">
      <PageHeader title="Aprobación" />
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
              <WorkspaceSwitcher
                workspaces={workspaces}
                activeWorkspaceId={activeWorkspaceId}
                onChange={setActiveWorkspaceId}
              />
            )}
          </>
        }
        end={
          filterOptions.length > 0 || (canApprove && !isAllMode && properties.length > 1) ? (
            <>
              {/* Un contrato une dos propiedades; registrarlo exige poder aprobar. */}
              {canApprove && !isAllMode && properties.length > 1 && (
                <EventContractDialog key={activeAlias} defaultProperty={activeAlias} />
              )}
              {filterOptions.length > 0 && (
                <ApprovalFilterChips options={filterOptions} value={activeFilter} onChange={setFilter} />
              )}
            </>
          ) : undefined
        }
      />

      {otherPropertiesCount > 0 && (
        <PageNotice>
          <span className="flex flex-wrap items-center justify-between gap-2">
            <span>
              {otherPropertiesCount === 1
                ? 'Hay 1 cambio más listo para publicar en otra propiedad activa.'
                : `Hay ${otherPropertiesCount} cambios más listos para publicar en otras propiedades activas.`}
            </span>
            <Button type="button" variant="outline" size="sm" onClick={() => setViewedAlias(ALL_PROPERTIES)}>
              Ver todas
            </Button>
          </span>
        </PageNotice>
      )}

      {isAllMode && (
        <PageNotice>Vista de solo lectura con las propiedades activas. Elige una propiedad puntual para publicar.</PageNotice>
      )}

      {diff.liveStatus === 'unavailable' && (
        <PageNotice tone="danger">
          <span className="flex flex-wrap items-center justify-between gap-2">
            <span>No se pudo leer la versión publicada en GTM, así que no se puede confirmar qué está en vivo. Vuelve a leerla antes de publicar.</span>
            <Button type="button" variant="outline" size="sm" onClick={() => void refetch()}>
              Reintentar
            </Button>
          </span>
        </PageNotice>
      )}

      {/* Dos columnas en xl: la cola de publicación y, al costado, los ajustes pedidos antes (contexto de lo que se está por aprobar). Una sola columna en anchos menores. */}
      <div
        className={
          mergedRejections.length > 0
            ? 'grid flex-1 grid-cols-1 items-start gap-6 xl:grid-cols-[minmax(0,1fr)_320px]'
            : 'flex flex-1 flex-col gap-5'
        }
      >
        <div className="flex min-w-0 flex-col gap-3">
          {!hasVisibleChanges ? (
            <EmptyState
              icon={CheckCircle2}
              message="No hay cambios pendientes de publicar en este workspace."
            />
          ) : (
            <>
              {activeFilter === 'all' && (
                <TagContextsSection
                  contexts={allTab.contexts}
                  otherChanges={allTab.otherChanges}
                  tab="added"
                  emptyMessage="No hay cambios pendientes de publicar."
                  onSelectContext={(context) => openTagModal(context, tagStateBadge(context.tag.entity, context.bucket ?? 'added'))}
                  selection={approvalSelection}
                />
              )}

              {activeFilter === 'added' && addedVisibleCount > 0 && (
                <TagContextsSection
                  contexts={addedTab.contexts}
                  otherChanges={addedTab.otherChanges}
                  tab="added"
                  emptyMessage="No hay tags agregados."
                  onSelectContext={(context) => openTagModal(context, tagStateBadge(context.tag.entity, 'added'))}
                  selection={approvalSelection}
                />
              )}

              {activeFilter === 'modified' && modifiedVisibleCount > 0 && (
                <TagContextsSection
                  contexts={modifiedTab.contexts}
                  otherChanges={modifiedTab.otherChanges}
                  tab="modified"
                  emptyMessage="No hay tags modificados."
                  onSelectContext={(context) => openTagModal(context, tagStateBadge(context.tag.entity, 'modified'))}
                  selection={approvalSelection}
                />
              )}

              {activeFilter === 'removed' && removedVisibleCount > 0 && (
                <TagContextsSection
                  contexts={removedTab.contexts}
                  otherChanges={removedTab.otherChanges}
                  tab="removed"
                  emptyMessage="No hay tags eliminados."
                  onSelectContext={(context) => openTagModal(context, tagStateBadge(context.tag.entity, 'removed'))}
                  selection={approvalSelection}
                />
              )}
            </>
          )}
        </div>
        <RecentRejectionsAside rejections={mergedRejections} showPropertyAlias={isAllMode} />
      </div>

      <EntityDetailModal
        context={modalStep === 'tag' ? activeContext : null}
        badge={activeBadge}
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
      <PublishConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        diff={diff}
        pendingItems={pendingItems}
        selectedIds={selectedIds}
        onConfirm={handleApprove}
        isPending={approve.isPending}
        isSuccess={approve.isSuccess}
        reset={approve.reset}
      />
      {!isAllMode && activeWorkspaceId && hasVisibleChanges && (
        <ApprovalActionsFab
          propertyAlias={activeAlias}
          workspaceId={activeWorkspaceId}
          disabled={approve.isPending || !canApprove || diff.liveStatus === 'unavailable'}
          disabledTitle={
            diff.liveStatus === 'unavailable'
              ? 'No se pudo leer la versión publicada en GTM. Inténtalo nuevamente antes de publicar.'
              : canApprove
                ? undefined
                : 'Necesitas ser aprobador o administrador de esta propiedad.'
          }
          selectedIds={selectedIds}
          onApprove={() => {
            approve.reset();
            setConfirmOpen(true);
          }}
        />
      )}
    </PageContainer>
  );
}
