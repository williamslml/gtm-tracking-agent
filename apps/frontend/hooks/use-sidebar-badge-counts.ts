'use client';

import { useQueries } from '@tanstack/react-query';
import { useSearchParams } from 'next/navigation';
import { api } from '../lib/api-client';
import { approvalScope, useViewedAlias } from '../lib/approval-scope';
import { countPendingNeedingAction, countReadyForApproval } from '../lib/sidebar-badges';
import type { PendingItem, WorkspaceDiff } from '../lib/types';
import { useActiveProperties } from './use-active-properties';
import { useCatalogHealthSummary } from './use-catalog-validation';
import { useWorkspaces } from './use-workspaces';

export const SIDEBAR_BADGE_REFRESH_MS = 60 * 1000;

/**
 * Cantidad de items que necesitan atención en Pendientes/Aprobación, para el
 * badge numérico del sidebar (pedido explícito del usuario: "debe tener un
 * badge de cantidad si tiene 1 o mas items, si no no debe aparecer"). Acotado
 * a las propiedades activas del selector — mismo alcance que ya usan esas
 * dos pantallas (`usePendingItems`/`useWorkspaceDiff`), nunca "todas las
 * propiedades accesibles" (esa vista no existe en ningún otro lugar de la
 * app). `useQueries` (en vez de mapear `usePendingItems` sobre un array) porque
 * la cantidad de propiedades activas es dinámica — un hook de React no se
 * puede llamar dentro de un `.map()`.
 *
 * Mismas queryKey que `usePendingItems`/`useWorkspaceDiff` (workspaceId =
 * activeWorkspaceId de la propiedad, el mismo que eligen las pantallas) para
 * compartir caché con esas pantallas cuando el usuario ya está ahí — nunca
 * duplica el fetch. Sin el `refetchInterval: 5000` que usa `usePendingItems`
 * (pensado para seguir un QA corriendo en vivo dentro del panel): acá es solo
 * un vistazo ambiental en el sidebar, que se refresca solo al montar/volver a
 * la pestaña más un intervalo largo de resguardo. El diff cuesta cuatro
 * lecturas de GTM, por eso se mantiene fresco durante el mismo minuto y no
 * se revalida al enfocar la ventana.
 */
export function useSidebarBadgeCounts() {
  const { activeAliases, properties } = useActiveProperties();
  // El workspace activo de cada propiedad, igual que las pantallas: así la
  // consulta es la misma (no se pide el diff dos veces) y cuenta lo mismo.
  // Lo que cuenta el menú es lo que muestra la pantalla: la propiedad que se está viendo
  // (o las dos en «Todos») y, en una sola propiedad, el workspace elegido en `?workspace=`.
  const [viewedAlias] = useViewedAlias();
  const scope = approvalScope(activeAliases, viewedAlias);
  const scopedAlias = scope.isAll ? null : (scope.aliases[0] ?? null);
  const { data: scopedWorkspaces } = useWorkspaces(scopedAlias);
  const requestedWorkspace = useSearchParams()?.get('workspace') ?? null;
  const requestedIsValid = requestedWorkspace !== null && (scopedWorkspaces ?? []).some((workspace) => workspace.workspaceId === requestedWorkspace);
  const workspaceOf = (alias: string) =>
    (alias === scopedAlias && requestedIsValid ? requestedWorkspace : null) ??
    properties.find((property) => property.alias === alias)?.activeWorkspaceId ??
    null;
  const withWorkspace = (alias: string) => {
    const workspaceId = workspaceOf(alias);
    return workspaceId ? `?workspaceId=${encodeURIComponent(workspaceId)}` : '';
  };

  const pendingQueries = useQueries({
    queries: activeAliases.map((alias) => ({
      queryKey: ['pending-items', alias, workspaceOf(alias)],
      queryFn: () => api.get<PendingItem[]>(`/properties/${alias}/pending-items${withWorkspace(alias)}`),
      staleTime: SIDEBAR_BADGE_REFRESH_MS,
      refetchInterval: SIDEBAR_BADGE_REFRESH_MS,
      refetchIntervalInBackground: false,
      refetchOnWindowFocus: false,
    })),
  });

  const diffQueries = useQueries({
    queries: activeAliases.map((alias) => ({
      queryKey: ['diff', alias, workspaceOf(alias)],
      queryFn: () => api.get<WorkspaceDiff>(`/properties/${alias}/diff${withWorkspace(alias)}`),
      staleTime: SIDEBAR_BADGE_REFRESH_MS,
      refetchInterval: SIDEBAR_BADGE_REFRESH_MS,
      refetchIntervalInBackground: false,
      refetchOnWindowFocus: false,
    })),
  });

  const pendingCount = pendingQueries.reduce((sum, query) => sum + countPendingNeedingAction(query.data ?? []), 0);
  // Por propiedad, para que Aprobación muestre de dónde sale el total del menú
  // (el menú suma todas las propiedades activas; la pantalla muestra una o «Todas»).
  const approvalCountByAlias: Record<string, number> = {};
  diffQueries.forEach((query, index) => {
    const diff = query.data;
    const alias = activeAliases[index];
    if (diff && alias) approvalCountByAlias[alias] = countReadyForApproval(diff, pendingQueries[index]?.data ?? []);
  });
  // El número del menú: solo las propiedades que muestra la pantalla de Aprobación.
  const approvalCount = scope.aliases.reduce((sum, alias) => sum + (approvalCountByAlias[alias] ?? 0), 0);

  // Eventos «Fallido» del Catálogo (validación en vivo): aviso dentro de la app.
  const healthSummary = useCatalogHealthSummary();
  const catalogFailedCount = healthSummary.data?.failed ?? 0;

  return { pendingCount, approvalCount, approvalCountByAlias, catalogFailedCount };
}
