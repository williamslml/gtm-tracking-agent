/**
 * Versión del servicio de un espacio (Worker y base en Cloudflare) y su
 * actualización. Todo pasa por el proceso principal (`space-update.cjs`): ahí se
 * compara con la versión que trae esta app y, si quien organiza lo pide, se
 * aplican las migraciones y se publica el código nuevo.
 */
import { APP_NAME } from './app-name';
import type { SpaceReference } from './space-client';

export type SpaceUpdateState = 'current' | 'update_available' | 'update_required' | 'app_update_available' | 'app_update_required';

export type SpaceUpdateStatus = {
  ok: true;
  state: SpaceUpdateState;
  /** Esta app no puede trabajar con el espacio hasta que se actualice uno de los dos. */
  blocking: boolean;
  workerVersion: number;
  bundledVersion: number;
  role: 'owner' | 'member';
  owner: { email: string; displayName: string | null } | null;
  canUpdate: boolean;
  reason: 'owner_must_update' | 'not_on_this_computer' | null;
  auto: boolean;
  lastFailure: { error: string; at: number; targetVersion: number | null } | null;
  /** La última actualización no respondió bien y se puede volver a la versión anterior del servicio. */
  rollbackAvailable?: boolean;
};

export type SpaceUpdateResult =
  | { ok: true; updated: true; migrationsApplied: number; verified: boolean; workerVersion: number;
      /** Punto de restauración de la base tomado antes de migrar (D1 Time Travel). */
      backup?: { bookmark: string; restoreCommand: string }; rollbackAvailable?: boolean }
  | { ok: true; updated: false; state: SpaceUpdateState }
  | { ok: false; error: string; detail?: string };

export type SpaceRollbackResult =
  | { ok: true; rolledBack: true; verified: boolean; workerVersion: number }
  | { ok: false; error: string; detail?: string };

const UPDATE_ERRORS: Record<string, string> = {
  backup_failed: 'No se pudo guardar un punto de restauración de la base. No se cambió nada. Inténtalo nuevamente.',
  secret_missing_protected: 'Falta una clave del servicio y el espacio ya tiene cuentas. No se creó otra para no dejarlas inservibles.',
  secret_create_failed: 'No se pudo crear una clave nueva del servicio. Inténtalo nuevamente.',
  binding_create_failed: 'No se pudo crear un recurso nuevo del servicio en Cloudflare. Inténtalo nuevamente.',
  rollback_failed: 'No se pudo volver a la versión anterior. Inténtalo nuevamente.',
  rollback_unavailable: 'No hay una versión anterior a la que volver.',
  update_in_progress: 'La actualización ya está en curso.',
  update_locked: 'Otro equipo está actualizando este espacio. Inténtalo nuevamente en unos minutos.',
  migration_failed: 'No se pudo actualizar la base del espacio. El espacio sigue funcionando con la versión anterior. Inténtalo nuevamente en unos minutos.',
  deploy_failed: 'La base quedó lista, pero no se pudo publicar el servicio nuevo. El espacio sigue funcionando. Inténtalo nuevamente.',
  cloudflare_not_connected: 'Conecta Cloudflare en este equipo para actualizar el espacio.',
  cloudflare_account_unavailable: 'La sesión de Cloudflare de este equipo no tiene acceso a la cuenta del espacio. Conecta la cuenta correcta.',
  cloudflare_failed: 'Cloudflare no respondió como se esperaba. Revisa tu conexión e inténtalo nuevamente.',
  app_update_required: `El espacio ya usa una versión más nueva. Instala la última versión de ${APP_NAME}.`,
  not_on_this_computer: 'Este equipo todavía no sabe dónde está el espacio en Cloudflare. Actualízalo una vez desde el equipo donde lo creaste.',
  owner_required: 'Solo la persona propietaria puede actualizar el espacio.',
  network_error: 'No se pudo conectar con el espacio. Revisa tu conexión e inténtalo nuevamente.',
};

export const updateErrorMessage = (code: string) =>
  UPDATE_ERRORS[code] ?? 'No se pudo actualizar el espacio. Inténtalo nuevamente.';

/** Errores de Cloudflare que se resuelven conectando la cuenta. */
export const needsCloudflareLogin = (code: string) => code === 'cloudflare_not_connected' || code === 'cloudflare_account_unavailable';

function api() {
  const value = window.desktopBridge?.spaceUpdate;
  if (!value) throw new Error(`Abre ${APP_NAME} en tu equipo para usar los espacios.`);
  return value;
}

/** `null` si el espacio no respondió: no se muestra aviso por eso. */
export async function checkSpaceUpdate(space: SpaceReference): Promise<SpaceUpdateStatus | null> {
  const result = await api().check({ key: space.key });
  return result.ok ? result : null;
}

export const applySpaceUpdate = (space: SpaceReference) => api().apply({ key: space.key });

/** Vuelve el servicio a la versión que tenía antes de la última actualización. No toca los datos. */
export const rollbackSpaceUpdate = (space: SpaceReference) => api().rollback({ key: space.key });

export const setSpaceAutoUpdate = (space: SpaceReference, auto: boolean) => api().setAuto({ key: space.key, auto });

/** Texto para pedirle la actualización a quien organiza. */
export function ownerUpdateMessage(spaceName: string, ownerName: string | null, blocking: boolean) {
  const greeting = ownerName ? `Hola, ${ownerName}.` : 'Hola.';
  const reason = blocking ? 'necesita una actualización para seguir funcionando' : 'tiene una actualización pendiente';
  return `${greeting} El espacio «${spaceName}» de ${APP_NAME} ${reason}. Ábrelo en ${APP_NAME} y elige «Actualizar».`;
}
