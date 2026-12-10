'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../lib/api-client';
import type { CatalogExportFormat, CatalogFilters, CatalogRow } from '../lib/types';
import { VALIDATION_POLL_MS } from './use-catalog-validation';

function toQueryString(filters: CatalogFilters): string {
  const params = new URLSearchParams();
  if (filters.propertyAlias) params.set('propertyAlias', filters.propertyAlias);
  if (filters.status) params.set('status', filters.status);
  if (filters.sinceDate) params.set('sinceDate', filters.sinceDate);
  if (filters.untilDate) params.set('untilDate', filters.untilDate);
  if (filters.search) params.set('search', filters.search);
  if (filters.containerVersionId) params.set('containerVersionId', filters.containerVersionId);
  if (filters.missingDescription) params.set('missingDescription', 'true');
  if (filters.health) params.set('health', filters.health);
  const query = params.toString();
  return query ? `?${query}` : '';
}

/** Vista cross-propiedad — `propertyAlias` viaja como un filtro más, no como parte de la ruta (ver src/catalog/routes.ts). */
export function useCatalog(filters: CatalogFilters, options: { enabled?: boolean } = {}) {
  return useQuery({
    queryKey: ['catalog', filters],
    queryFn: () => api.get<CatalogRow[]>(`/catalog${toQueryString(filters)}`),
    enabled: options.enabled,
    // Con validaciones en cola, se refresca solo hasta que terminen.
    refetchInterval: (query) =>
      Array.isArray(query.state.data) && query.state.data.some((row) => row.health?.queued) ? VALIDATION_POLL_MS : false,
  });
}

export function useExportCatalog() {
  return useMutation({
    mutationFn: (input: CatalogFilters & { format: CatalogExportFormat }) => api.post<{ fileUrl: string }>('/catalog/export', input),
  });
}

/**
 * Único carve-out a "el catálogo es de solo lectura" (ver src/catalog/routes.ts)
 * — agregar/corregir la descripción de un parámetro puntual, nunca borrarla
 * (no hay ningún input que acepte mandar `description: ''`, y el backend
 * la rechaza igual si llegara). `queryKey: ['catalog']` sin acotar invalida
 * tanto la vista de Catálogo como la de Historial (misma key, distintos filtros).
 */
export function useUpdateParameterDescription(propertyAlias: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, name, description }: { id: string; name: string; description: string }) =>
      api.put<CatalogRow>(`/properties/${propertyAlias}/catalog/${id}/parameters/${encodeURIComponent(name)}`, { description }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['catalog'] }),
  });
}
