/**
 * Resolución del workspace activo de una propiedad, con validación de
 * pertenencia cuando quien llama indica un `workspaceId`.
 */
import { AppError } from '../lib/errors.js';
import { getGtmClient, getProperty } from './client.js';

/** Solo guarda los aciertos (nunca un rechazo) y por poco tiempo. */
const VERIFIED_WORKSPACE_TTL_MS = 60_000;
const verifiedWorkspaces = new Map<string, number>();

/**
 * `override` es un workspace elegido de forma explícita, para operar sobre uno aislado
 * (`gtm_create_isolated_workspace`), que nunca reemplaza `activeWorkspaceId`. Sin `override`, usa el activo.
 *
 * **El `override` se valida contra GTM**: los ids de workspace son enteros chicos por contenedor (`"1"`,
 * `"2"`, …), así que aceptarlos sin verificar dejaría leer y **modificar** los pendientes de otra
 * propiedad. El atajo contra `activeWorkspaceId` evita la llamada a GTM en el caso normal.
 */
export async function resolveWorkspaceId(
  propertyAlias: string,
  override?: string
): Promise<string> {
  const property = await getProperty(propertyAlias);
  if (override) {
    if (override === property.activeWorkspaceId) return override;
    // Pertenecer a una propiedad no cambia en segundos y cada comprobación es una lectura a Google.
    const cacheKey = JSON.stringify([propertyAlias, property.containerId, override]);
    if ((verifiedWorkspaces.get(cacheKey) ?? 0) > Date.now()) return override;
    const client = getGtmClient();
    const workspaces = await client.listWorkspaces(property);
    if (!workspaces.some((workspace) => workspace.workspaceId === override)) {
      throw new AppError('VALIDATION_ERROR', `El workspace "${override}" no pertenece a "${propertyAlias}".`);
    }
    verifiedWorkspaces.set(cacheKey, Date.now() + VERIFIED_WORKSPACE_TTL_MS);
    return override;
  }
  if (!property.activeWorkspaceId) {
    throw new AppError('VALIDATION_ERROR', `La propiedad "${propertyAlias}" todavía no tiene un workspace activo.`);
  }
  return property.activeWorkspaceId;
}
