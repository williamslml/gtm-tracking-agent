/**
 * Rutas de recursos de la API de Tag Manager para una propiedad.
 */
import type { GtmPropertyRecord } from '../gtm-client.js';

export function containerPath(property: GtmPropertyRecord): string {
  return `accounts/${property.accountId}/containers/${property.containerId}`;
}

export function workspacePath(property: GtmPropertyRecord, workspaceId: string): string {
  return `${containerPath(property)}/workspaces/${workspaceId}`;
}

export function versionPath(property: GtmPropertyRecord, containerVersionId: string): string {
  return `${containerPath(property)}/versions/${containerVersionId}`;
}

/** Tope de páginas por listado: protege de un `nextPageToken` que nunca termina. */
const MAX_LIST_PAGES = 100;

/**
 * Junta todas las páginas de un listado de la API. Sin esto, todo lo que pasa
 * de la primera página se pierde sin aviso (un permiso que no se revoca, un
 * workspace que "no existe", una entidad gestionada que se da por borrada).
 */
export async function listAllPages<T>(
  fetchPage: (pageToken: string | undefined) => Promise<[T[] | undefined, string | null | undefined]>
): Promise<T[]> {
  const all: T[] = [];
  let pageToken: string | undefined;
  for (let page = 0; page < MAX_LIST_PAGES; page++) {
    const [items, next] = await fetchPage(pageToken);
    all.push(...(items ?? []));
    if (!next) return all;
    pageToken = next;
  }
  return all;
}
