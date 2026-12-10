'use client';

import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useCallback } from 'react';
import { useProperties } from './use-properties';
import { useWorkspaces } from './use-workspaces';

/**
 * Workspace activo dentro de la propiedad elegida — vive en `?workspace=`,
 * separado de `?properties=` (useActiveProperties). Por defecto es el
 * `activeWorkspaceId` de la propiedad; existe para poder elegir un
 * workspace aislado (`gtm_create_isolated_workspace`, REQUIREMENTS.md 1.4)
 * que nunca reemplaza al activo y si no, sería invisible en Pendientes/
 * Aprobación. Solo tiene sentido mostrarlo si hay más de un workspace —
 * ver WorkspaceSwitcher.
 *
 * El valor de `?workspace=` se descarta si no pertenece a la propiedad
 * actual (ej. quedó de haber mirado otra propiedad antes) — nunca se manda
 * un workspaceId de otra propiedad por error.
 */
export function useActiveWorkspace(propertyAlias: string | null) {
  const { data: workspaces, isLoading: isLoadingWorkspaces } = useWorkspaces(propertyAlias);
  const { data: properties } = useProperties();
  const searchParams = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();

  const property = properties?.find((candidate) => candidate.alias === propertyAlias);
  const requested = searchParams.get('workspace');
  const requestedIsValid = requested !== null && (workspaces ?? []).some((workspace) => workspace.workspaceId === requested);
  const activeWorkspaceId = (requestedIsValid ? requested : property?.activeWorkspaceId) ?? null;

  const setActiveWorkspaceId = useCallback(
    (workspaceId: string) => {
      const params = new URLSearchParams(searchParams);
      params.set('workspace', workspaceId);
      router.replace(`${pathname}?${params.toString()}`);
    },
    [pathname, router, searchParams]
  );

  return { workspaces: workspaces ?? [], activeWorkspaceId, setActiveWorkspaceId, isLoading: isLoadingWorkspaces };
}
