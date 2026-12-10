/**
 * Versión del SDK de tracking que sirve el Worker de un espacio y «Actualizar SDK». El SDK lo sirve cada
 * espacio desde su propia cuenta de Cloudflare; la actualización es opcional y descarga solo lanzamientos
 * firmados (el proceso principal verifica la firma y los hashes, `apps/desktop/src/sdk-update.cjs`).
 */
import { APP_NAME } from './app-name';
import type { SpaceReference } from './space-client';

export type SdkUpdateStatus =
  | {
      ok: true;
      state: 'up_to_date' | 'update_available' | 'error';
      role: 'owner' | 'member';
      owner: { email: string; displayName: string | null } | null;
      installedVersion: string | null;
      bundledVersion: string;
      release: { version: string; notes: string[]; minAppVersion: string } | null;
      error?: string;
      canUpdate: boolean;
      reason: 'owner_must_update' | 'space_not_current' | 'app_update_required' | null;
    }
  | { ok: false; error: string };

export type SdkUpdateResult =
  | { ok: true; updated: true; verified: boolean; sdkVersion: string; rollbackAvailable?: boolean }
  | { ok: false; error: string; detail?: string };

const SDK_ERRORS: Record<string, string> = {
  release_unreachable: 'No se pudo consultar las versiones nuevas del SDK. Revisa tu conexión e inténtalo nuevamente.',
  release_timeout: 'La consulta de versiones del SDK tardó demasiado. Inténtalo nuevamente.',
  release_not_found: 'No se encontró el lugar donde se publican las versiones del SDK.',
  release_none: 'Todavía no hay versiones nuevas del SDK publicadas.',
  release_incomplete: 'La versión más nueva del SDK no está completa. Inténtalo más tarde.',
  release_keys_missing: `Esta versión de ${APP_NAME} todavía no puede verificar versiones del SDK. Actualiza la aplicación.`,
  release_keys_invalid: `Esta versión de ${APP_NAME} no puede verificar versiones del SDK. Actualiza la aplicación.`,
  release_untrusted_key: 'La versión nueva del SDK no está firmada con una llave conocida. No se instaló.',
  release_signature_invalid: 'No se pudo comprobar la firma de la versión nueva del SDK. No se instaló.',
  release_manifest_invalid: 'La información de la versión nueva del SDK no es válida. No se instaló.',
  release_file_mismatch: 'Los archivos de la versión nueva del SDK no coinciden con lo firmado. No se instaló.',
  release_too_large: 'Los archivos de la versión nueva del SDK son más grandes de lo permitido. No se instaló.',
  release_url_rejected: 'La dirección de descarga de la versión nueva del SDK no es segura. No se instaló.',
  release_source_invalid: 'La dirección configurada para las versiones del SDK no es válida.',
  release_changed: 'Salió otra versión del SDK mientras la revisabas. Revisa las notas y vuelve a confirmar.',
  app_update_required: `Esta versión del SDK necesita una versión más nueva de ${APP_NAME}.`,
  space_not_current: 'Actualiza primero el servicio del espacio y vuelve a intentarlo.',
  sdk_not_newer: 'El espacio ya tiene esta versión del SDK o una más nueva.',
  sdk_newer_than_local: 'El espacio ya sirve un SDK más nuevo que el de esta aplicación. Usa «Actualizar SDK» para continuar.',
  sdk_not_served: 'El espacio no sirvió el SDK nuevo. Puedes volver a la versión anterior.',
  owner_required: 'Solo la persona propietaria puede actualizar el SDK.',
  update_in_progress: 'Ya hay una actualización en curso.',
  update_locked: 'Otro equipo está actualizando este espacio. Inténtalo nuevamente en unos minutos.',
  not_on_this_computer: 'Este equipo todavía no sabe dónde está el espacio en Cloudflare. Actualízalo una vez desde el equipo donde lo creaste.',
  cloudflare_not_connected: 'Conecta Cloudflare en este equipo para actualizar el SDK.',
  cloudflare_account_unavailable: 'La sesión de Cloudflare de este equipo no tiene acceso a la cuenta del espacio. Conecta la cuenta correcta.',
  deploy_failed: 'No se pudo publicar el SDK nuevo. El espacio sigue funcionando con el anterior. Inténtalo nuevamente.',
  backup_failed: 'No se pudo guardar un punto de restauración. No se cambió nada. Inténtalo nuevamente.',
};

export const sdkErrorMessage = (code: string) => SDK_ERRORS[code] ?? 'No se pudo actualizar el SDK. Inténtalo nuevamente.';

function api() {
  const value = window.desktopBridge?.sdkUpdate;
  if (!value) throw new Error(`Abre ${APP_NAME} en tu equipo para usar los espacios.`);
  return value;
}

export const getSdkUpdateStatus = (space: SpaceReference): Promise<SdkUpdateStatus> => api().status({ key: space.key });
export const applySdkUpdate = (space: SpaceReference, version: string): Promise<SdkUpdateResult> => api().apply({ key: space.key, version });
