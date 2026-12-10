/**
 * Detección de espacios en la cuenta de Cloudflare antes de crear uno, y lo que se
 * puede hacer con lo que ya existe: entrar, retomar una creación interrumpida o
 * eliminarla. Todo pasa por el proceso principal (`space-lifecycle.cjs`), que vuelve a
 * comprobar de quién es cada recurso antes de tocarlo. De otras personas solo llega
 * cuántos espacios hay: ni nombre ni dirección.
 */
import { APP_NAME } from './app-name';
import type { SpaceReference } from './space-client';

export type CreationStep =
  | 'preparing' | 'database_created' | 'migrations_applied' | 'meta_written' | 'worker_deployed' | 'secrets_set' | 'bootstrap_pending';

export type OwnCompleteSpace = {
  kind: 'own_complete';
  resourceName: string;
  name: string;
  workerUrl: string | null;
  outdated: boolean;
  updateState: string | null;
};

export type OwnPartialSpace = {
  kind: 'own_partial';
  resourceName: string;
  name: string;
  step: CreationStep | string;
};

export type DetectedSpace = OwnCompleteSpace | OwnPartialSpace;

export type SpaceDetection = {
  spaces: DetectedSpace[];
  /** Espacios completos de otras personas en la misma cuenta de Cloudflare. */
  foreignComplete: number;
  /** `false` si no se pudo consultar el directorio de cuentas: solo se revisó Cloudflare. */
  directoryAvailable: boolean;
};

type Failure = { ok: false; error?: string; message?: string };
const GENERIC = 'No se pudo completar la solicitud. Inténtalo nuevamente.';

function api() {
  const value = window.desktopBridge?.spaceLifecycle;
  if (!value) throw new Error(`Abre ${APP_NAME} en tu equipo para usar los espacios.`);
  return value;
}

/** Quita el prefijo con que Electron antepone el canal al mensaje del proceso principal. */
function cleanMessage(error: unknown): string {
  const text = error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '') : '';
  return text || GENERIC;
}

async function call<T extends { ok: true }>(run: () => Promise<T | Failure>): Promise<T> {
  let result: T | Failure;
  try { result = await run(); } catch (error) { throw new Error(cleanMessage(error)); }
  if (!result.ok) throw Object.assign(new Error(result.message || GENERIC), { code: result.error });
  return result;
}

export async function detectSpaces(accountId: string): Promise<SpaceDetection> {
  const result = await call(() => api().detect({ accountId }));
  return { spaces: result.spaces, foreignComplete: result.foreignComplete, directoryAvailable: result.directoryAvailable };
}

/** Entra a un espacio propio que ya existe en la cuenta: lo agrega a este equipo con la clave de la cuenta. */
export async function connectExistingSpace(accountId: string, resourceName: string): Promise<SpaceReference> {
  return (await call(() => api().connect({ accountId, resourceName }))).space;
}

/** Retoma una creación interrumpida y termina el alta. Puede tardar unos minutos. */
export async function resumeSpace(accountId: string, resourceName: string, displayName?: string): Promise<SpaceReference> {
  return (await call(() => api().resume({ accountId, resourceName, ...(displayName ? { displayName } : {}) }))).space;
}

/** Elimina una creación a medias. `confirmName` es el nombre exacto que se le mostró a la persona. */
export async function deleteIncompleteSpace(accountId: string, resourceName: string): Promise<void> {
  await call(() => api().remove({ accountId, resourceName, confirmName: resourceName }));
}

const STEP_LABELS: Record<string, string> = {
  preparing: 'Sin avance',
  database_created: 'Base de datos creada',
  migrations_applied: 'Base de datos lista',
  meta_written: 'Espacio registrado',
  worker_deployed: 'Servicio publicado',
  secrets_set: 'Casi listo',
  bootstrap_pending: 'Casi listo',
};

export const creationStepLabel = (step: string) => STEP_LABELS[step] ?? 'Creación interrumpida';
