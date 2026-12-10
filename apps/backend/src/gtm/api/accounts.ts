/**
 * Cuentas, contenedores y permisos de usuario de GTM (acciones
 * administrativas sin `GtmPropertyRecord`). `GtmClient` delega aquí.
 */
import type { tagmanager_v2 } from 'googleapis';
import { AppError, wrapGtmError } from '../../lib/errors.js';
import { listAllPages } from './paths.js';

/**
 * Crea un contenedor nuevo dentro de una cuenta de GTM ya existente —
 * a diferencia del resto de los métodos de `GtmClient`, no recibe
 * GtmPropertyRecord porque todavía no hay ninguna propiedad registrada
 * (esto es lo que la vuelve posible). Requiere `accountId` de una cuenta
 * real ya creada a mano en tagmanager.google.com — la API de GTM no tiene
 * forma de crear cuentas, solo contenedores dentro de una existente.
 * Solo se invoca desde src/gtm/container-routes.ts (acción administrativa,
 * ver ARCHITECTURE.md sección 12.1) — nunca desde una tool de chat, porque
 * sin propertyAlias no hay RBAC por propiedad que aplicarle.
 */
export async function createContainer(
  api: tagmanager_v2.Tagmanager,
  accountId: string,
  name: string,
  usageContext: Array<'web' | 'android' | 'ios'>
): Promise<{ containerId: string; publicId: string }> {
  try {
    const { data } = await api.accounts.containers.create({
      parent: `accounts/${accountId}`,
      requestBody: { name, usageContext },
    });
    if (!data.containerId || !data.publicId) {
      throw new AppError('GTM_API_ERROR', `GTM no devolvió containerId/publicId al crear el contenedor "${name}"`);
    }
    return { containerId: data.containerId, publicId: data.publicId };
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw wrapGtmError(error, `createContainer(${accountId})`);
  }
}

/**
 * Cuentas de GTM visibles para la credencial que llama — usado por el
 * wizard de onboarding (src/gtm/onboarding-routes.ts) para poblar el
 * selector de cuenta sin que el admin tenga que escribir el accountId a
 * mano. Requiere `tagmanager.readonly` (ya lo tiene cualquier credencial
 * de agente); nunca se llama con la Service Account compartida acá — el
 * wizard usa la conexión de Google de la organización activa (resolveOrganizationGoogleCredential).
 */
export async function listAccounts(api: tagmanager_v2.Tagmanager): Promise<Array<{ accountId: string; name: string }>> {
  try {
    const accounts = await listAllPages(async (pageToken) => {
      const { data } = await api.accounts.list({ pageToken });
      return [data.account, data.nextPageToken];
    });
    return accounts.map((a) => ({ accountId: a.accountId ?? '', name: a.name ?? '' }));
  } catch (error) {
    throw wrapGtmError(error, 'listAccounts()');
  }
}

export async function listContainers(
  api: tagmanager_v2.Tagmanager,
  accountId: string
): Promise<Array<{ containerId: string; name: string; publicId: string }>> {
  try {
    const containers = await listAllPages(async (pageToken) => {
      const { data } = await api.accounts.containers.list({ parent: `accounts/${accountId}`, pageToken });
      return [data.container, data.nextPageToken];
    });
    return containers.map((c) => ({
      containerId: c.containerId ?? '',
      name: c.name ?? '',
      publicId: c.publicId ?? '',
    }));
  } catch (error) {
    throw wrapGtmError(error, `listContainers(${accountId})`);
  }
}

/**
 * Otorga permiso Approve o Publish a una Service Account sobre un
 * contenedor puntual — reemplaza el paso manual de tagmanager.google.com →
 * Admin → User Management. Requiere
 * `tagmanager.manage.users` en la credencial que llama, que además ya
 * tiene que ser admin/user de esa cuenta de GTM (nunca la Service Account:
 * no puede darse permisos a sí misma antes de tenerlos).
 *
 * Bug real corregido (2026-09-15, hallazgo del usuario contra "Sitio
 * de prueba", reproducido en vivo probando cada nivel de permiso): la
 * cuenta editora (`getAgentServiceAccountEmail()`) se otorgaba con nivel
 * `'edit'`, asumiendo que alcanzaba para `workspaces.create_version` (así
 * lo documenta Google — el scope de OAuth `tagmanager.edit.containerversions`,
 * que sí tenemos, en teoría cubre esto). En la práctica, la API de GTM
 * rechazó `create_version` con nivel `'edit'` real en GTM (404 "Not found
 * or permission denied", sin importar el scope de OAuth) y solo funcionó
 * con nivel `'approve'` — un nivel de permiso de GTM (no de OAuth) por
 * ENCIMA de Editar pero seguía por DEBAJO de Publicar en la jerarquía de
 * GTM (Ninguno < Leer < Editar < Aprobar < Publicar). Esto NO afloja la
 * regla no negociable de SECURITY.md: el scope de OAuth de la cuenta
 * editora sigue sin `tagmanager.publish` nunca, y "Aprobar" en GTM sigue
 * sin poder publicar nada por sí solo — solo la cuenta de publicación
 * (nivel `'publish'` en GTM + scope `tagmanager.publish` en OAuth) puede,
 * y solo se usa detrás de una aprobación humana verificada
 * (`gtm_publish_version`). Ver `docs/SECURITY.md`.
 *
 * `accountAccess: { permission: 'user' }`, NO `'noAccess'` — esto último era
 * la intención original (mínimo privilegio: la Service Account solo
 * necesita acceso a contenedores puntuales, nunca a nivel cuenta), pero la
 * API real de GTM la rechaza en `create` con `userPermission.accountAccess:
 * Account users must include at least one account permission` (encontrado
 * en vivo, no documentado claramente por Google). `'user'` es el nivel más
 * bajo que la API acepta — solo permite listar la cuenta/sus contenedores,
 * la Service Account sigue sin poder tocar nada fuera de lo que le dé
 * `containerAccess` explícitamente.
 *
 * UNA cuenta de GTM puede tener VARIOS contenedores (una propiedad = un
 * contenedor, pero varias propiedades pueden compartir cuenta) — y
 * `UserPermission` es UN registro por (accountId, emailAddress), con
 * `containerAccess` como un array que cubre TODOS los contenedores de esa
 * cuenta a los que esa Service Account tiene acceso. Si la Service
 * Account ya tenía permiso sobre OTRO contenedor de esta misma cuenta
 * (wizard corrido antes para otra propiedad), `create` falla — el
 * fallback a `update` tiene que FUSIONAR con `containerAccess` ya
 * existente (reemplazando solo la entrada de este `containerId` si ya
 * estaba), nunca reemplazar el array entero: `update` es un PUT completo
 * del recurso, mandar solo el contenedor nuevo borraría en silencio el
 * acceso a los demás contenedores de esa cuenta.
 */
export async function grantContainerPermission(
  api: tagmanager_v2.Tagmanager,
  accountId: string,
  emailAddress: string,
  containerId: string,
  permission: 'approve' | 'publish'
): Promise<void> {
  const newEntry = { containerId, permission };
  try {
    await api.accounts.user_permissions.create({
      parent: `accounts/${accountId}`,
      requestBody: { accountId, emailAddress, accountAccess: { permission: 'user' }, containerAccess: [newEntry] },
    });
  } catch (createError) {
    try {
      const permissions = await listUserPermissions(api, accountId);
      const existing = permissions.find((p) => p.emailAddress === emailAddress);
      if (!existing?.path) throw createError;
      const mergedContainerAccess = [
        ...(existing.containerAccess ?? []).filter((c) => c.containerId !== containerId),
        newEntry,
      ];
      await api.accounts.user_permissions.update({
        path: existing.path,
        requestBody: {
          accountId,
          emailAddress,
          accountAccess: existing.accountAccess ?? { permission: 'user' },
          containerAccess: mergedContainerAccess,
        },
      });
    } catch (fallbackError) {
      throw wrapGtmError(fallbackError, `grantContainerPermission(${accountId}, ${emailAddress})`);
    }
  }
}

/**
 * Contraparte de `grantContainerPermission` — le saca a una Service
 * Account el acceso a UN contenedor puntual, sin tocar el acceso que
 * pueda tener sobre otros contenedores de la misma cuenta (mismo
 * `UserPermission.containerAccess` compartido, mismo motivo que el
 * merge de arriba). Si ese era el último contenedor al que tenía acceso,
 * borra el `UserPermission` entero en vez de dejarlo con
 * `containerAccess: []` (un permiso de cuenta vacío no tiene sentido en
 * GTM). Si la Service Account ya no tenía ningún permiso ahí (alguien lo
 * sacó a mano, o nunca se le llegó a otorgar), no falla — no hay nada que
 * revocar, es el estado final que se buscaba de todos modos.
 */
export async function revokeContainerPermission(
  api: tagmanager_v2.Tagmanager,
  accountId: string,
  emailAddress: string,
  containerId: string
): Promise<void> {
  try {
    const permissions = await listUserPermissions(api, accountId);
    const existing = permissions.find((p) => p.emailAddress === emailAddress);
    if (!existing?.path) return;
    const remainingContainerAccess = (existing.containerAccess ?? []).filter((c) => c.containerId !== containerId);
    if (remainingContainerAccess.length === 0) {
      await api.accounts.user_permissions.delete({ path: existing.path });
    } else {
      await api.accounts.user_permissions.update({
        path: existing.path,
        requestBody: {
          accountId,
          emailAddress,
          accountAccess: existing.accountAccess ?? { permission: 'user' },
          containerAccess: remainingContainerAccess,
        },
      });
    }
  } catch (error) {
    throw wrapGtmError(error, `revokeContainerPermission(${accountId}, ${emailAddress})`);
  }
}

function listUserPermissions(
  api: tagmanager_v2.Tagmanager,
  accountId: string
): Promise<tagmanager_v2.Schema$UserPermission[]> {
  return listAllPages(async (pageToken) => {
    const { data } = await api.accounts.user_permissions.list({ parent: `accounts/${accountId}`, pageToken });
    return [data.userPermission, data.nextPageToken];
  });
}
