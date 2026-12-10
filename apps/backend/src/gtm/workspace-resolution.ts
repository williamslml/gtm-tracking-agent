/**
 * Resolución del workspace activo de una propiedad, con validación de
 * pertenencia cuando el `workspaceId` viene del cliente.
 *
 * Vive en su propio módulo (y no en `client.ts`) para que las rutas que lo usan
 * dependan de un único punto: `client.ts` resuelve credenciales y construye el
 * cliente de GTM internamente, y eso hace imposible que un test mockee esa
 * construcción — acá `getGtmClientForCredential` se importa como dependencia
 * normal, así que un mock de `client.js` (como el de `tests/server.test.ts`)
 * también aplica a la validación.
 */
import { AppError } from '../lib/errors.js';
import { getGtmClientForCredential, getProperty } from './client.js';
import { resolveAgentCredential, type ResolvedGtmCredential } from './credentials.js';

/** Solo guarda los aciertos (nunca un rechazo) y por poco tiempo. */
const VERIFIED_WORKSPACE_TTL_MS = 60_000;
const verifiedWorkspaces = new Map<string, number>();

/**
 * `override` es el workspace elegido explícitamente en el frontend (selector de
 * workspace, más allá del activo) — necesario para que Pendientes/Aprobación
 * puedan operar sobre un workspace aislado (`gtm_create_isolated_workspace`,
 * REQUIREMENTS.md 1.4: "aislar un cambio... para aprobarlo de forma
 * independiente"), que nunca reemplaza `activeWorkspaceId`. Sin `override`,
 * cae al activo — usado por src/qa/routes.ts y src/approval/routes.ts.
 *
 * **El `override` viene del cliente, así que se valida contra GTM**: los ids
 * de workspace son enteros chicos por contenedor (`"1"`, `"2"`, …), así que
 * aceptarlos sin verificar pertenencia dejaba leer y **mutar** los pending
 * items de otra propiedad con un `?workspaceId=` ajeno (hallazgo real de
 * auditoría, 2026-09-18). El atajo contra `activeWorkspaceId` evita la llamada
 * a GTM en el caso normal.
 */
export async function resolveWorkspaceId(
  propertyAlias: string,
  override?: string,
  credential?: ResolvedGtmCredential
): Promise<string> {
  const property = await getProperty(propertyAlias);
  if (override) {
    if (override === property.activeWorkspaceId) return override;
    // Pertenecer a una propiedad no cambia en segundos: la pantalla y el contador
    // piden lo mismo varias veces por minuto y cada comprobación es una lectura a Google.
    const cacheKey = JSON.stringify([propertyAlias, property.containerId, override]);
    if ((verifiedWorkspaces.get(cacheKey) ?? 0) > Date.now()) return override;
    const client = getGtmClientForCredential(credential ?? (await resolveAgentCredential(propertyAlias)));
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
