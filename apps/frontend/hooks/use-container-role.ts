'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../lib/api-client';
import type { TaggingStyle } from '../lib/types';

/**
 * Ver apps/backend/src/gtm/container-roles.ts. Los roles no son exclusivos:
 * una propiedad puede ser constructor, tracking, las dos cosas o ninguna (no
 * gestionada).
 */
export type ContainerRole = 'builder' | 'tracking';

export type ScopeType = 'domain' | 'subdomain' | 'routes';

export interface ContainerScope {
  type: ScopeType;
  host: string | null;
  routes: string[];
}

export interface ContainerRoleRecord {
  propertyAlias: string;
  roles: ContainerRole[];
  confirmed: boolean;
  confirmedAt: string | null;
  confirmedBy: string | null;
  scope: ContainerScope;
  receivesFrom: string[];
}

export interface ContainerRoleInput {
  /** `[]` confirma la propiedad como no gestionada. */
  roles: ContainerRole[];
  scope: { type: ScopeType; host: string | null; routes: string[] };
  receivesFrom: string[];
  /**
   * Formas de etiquetar (paso de alta). Si viene, el backend las guarda antes
   * de decidir si instala el SDK: un constructor solo nativo nunca lo recibe.
   */
  taggingStyles?: TaggingStyle[];
}

/** Ver apps/backend/src/gtm/container-detection.ts. Solo sugiere, nunca guarda. */
export interface ContainerSuggestion {
  containerPublicId: string;
  /** `false`: detectado en el sitio pero no agregado a GTM Tracking Agent (solo información). */
  managed: boolean;
  propertyAlias: string | null;
  suggestedRoles: ContainerRole[];
  reasons: string[];
  scope: ContainerScope;
  loadsOn: string[];
  receivesFrom: string[];
  currentRoles: ContainerRole[];
  currentRoleConfirmed: boolean;
}

/** Un ID de destino visto en el sitio (G-XXXX, píxel, proyecto de Clarity). */
export interface DetectedPlatform {
  platform: string;
  platformId: string;
  loadsOn: string[];
  scope: ContainerScope;
  /** Propiedades de GTM Tracking Agent que ya lo gestionan; vacío = no gestionado. */
  managedBy: string[];
}

export interface ContainerDetectionResult {
  pages: Array<{ url: string; path: string; containerIds: string[]; platforms: Array<{ platform: string; id: string }>; error?: string }>;
  containers: ContainerSuggestion[];
  platforms: DetectedPlatform[];
  warnings: string[];
}

/** Contenedor de GTM o plataforma que está en el sitio pero la app no administra. */
export const NOT_MANAGED_LABEL = 'No gestionado';
export const NOT_MANAGED_PLATFORM_LABEL = 'No gestionada';

export const CONTAINER_ROLE_LABELS: Record<ContainerRole, string> = {
  builder: 'Constructor',
  tracking: 'Distribuidor',
};

export const CONTAINER_ROLE_HELP: Record<ContainerRole, string> = {
  builder: 'Arma los eventos en el sitio y los envía al dataLayer.',
  tracking: 'Envía esos eventos a las plataformas: GA4, Meta, Google Ads y otras.',
};

export function describeRoles(roles: ContainerRole[]): string {
  if (roles.length === 0) return 'No gestionada';
  return roles.map((role) => CONTAINER_ROLE_LABELS[role]).join(' y ');
}

export function describeScope(scope: ContainerScope): string {
  const host = scope.host ?? 'el sitio';
  if (scope.type === 'routes') return `Rutas: ${scope.routes.join(', ')} en ${host}`;
  if (scope.type === 'subdomain') return `Subdominio: ${host}`;
  return `Dominio: ${host}`;
}

export function useContainerRole(propertyAlias: string | null) {
  return useQuery({
    queryKey: ['container-role', propertyAlias],
    queryFn: () => api.get<ContainerRoleRecord>(`/properties/${encodeURIComponent(propertyAlias!)}/container-role`),
    enabled: propertyAlias !== null,
  });
}

export function useOrganizationContainerRoles(enabled = true) {
  return useQuery({
    queryKey: ['container-roles'],
    queryFn: () => api.get<{ roles: ContainerRoleRecord[]; conflicts: string[] }>('/organizations/active/container-roles'),
    enabled,
  });
}

export function useSaveContainerRole() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ alias, input }: { alias: string; input: ContainerRoleInput }) =>
      api.put<ContainerRoleRecord>(`/properties/${encodeURIComponent(alias)}/container-role`, input),
    onSuccess: (saved, { alias }) => {
      queryClient.setQueryData(['container-role', alias], saved);
      void queryClient.invalidateQueries({ queryKey: ['container-roles'] });
      // Confirmar o quitar un constructor cambia el estado del SDK.
      void queryClient.invalidateQueries({ queryKey: ['tracking-sdk-status', alias] });
      // El paso de alta también puede guardar las formas de etiquetar.
      void queryClient.invalidateQueries({ queryKey: ['properties'] });
    },
  });
}

export function useDetectContainers() {
  return useMutation({
    mutationFn: ({ alias, urls }: { alias: string; urls?: string[] }) =>
      api.post<ContainerDetectionResult>(
        `/properties/${encodeURIComponent(alias)}/container-detection`,
        urls ? { urls } : {}
      ),
  });
}
