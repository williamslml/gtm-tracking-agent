/**
 * Espacios compartidos desde la interfaz de escritorio. Todo pasa por el proceso
 * principal: ahí se guarda la lista local, se firman las solicitudes y se
 * restringe qué operaciones existen. La interfaz nunca llama al espacio.
 */
import { APP_NAME } from './app-name';

export type SpaceRole = 'owner' | 'member';

export interface SpaceReference {
  key: string;
  workerUrl: string;
  name: string;
  /** Informativo. El espacio comprueba los permisos reales en cada solicitud. */
  role: SpaceRole;
  joinedAt: number;
}

export interface SpaceDetails {
  name: string;
  createdAt: number;
  deviceId: string;
  member: { id: string; email: string; displayName: string | null; role: SpaceRole; canPublish: boolean };
}

export interface SpaceMember {
  id: string;
  email: string;
  displayName: string | null;
  role: SpaceRole;
  canPublish: boolean;
  joinedAt: number;
  /** Vacío cuando no corresponde ver los equipos de esa persona. */
  devices: Array<{ id: string; createdAt: number; current: boolean }>;
}

export interface SpaceInvitation {
  id: string;
  email: string;
  createdAt: number;
  expiresAt: number;
}

export type CreatedInvitation = { id: string; token: string; email: string; expiresAt: number; existingMember: boolean };
export type CloudflareStatus = { connected: boolean; email: string | null; accounts: Array<{ id: string; name: string }> };
export type SpaceResult = { ok: boolean; status: number; data?: unknown; error?: string };
export type JoinResult = { ok: true; space: SpaceReference; email: string } | { ok: false; error?: string };
export type SpaceOperation =
  | 'get-space' | 'list-members' | 'list-invitations' | 'create-invitation' | 'revoke-invitation'
  | 'remove-member' | 'set-publish' | 'remove-device' | 'create-password-reset';

const GENERIC_ERROR = 'No se pudo completar la solicitud. Inténtalo nuevamente.';

const ERROR_MESSAGES: Record<string, string> = {
  unauthorized: 'Este equipo no está registrado en el espacio. Pide una nueva invitación.',
  access_revoked: 'Ya no tienes acceso a este espacio. Para volver, pide una nueva invitación.',
  owner_required: 'Solo la persona propietaria del espacio puede hacer esto.',
  invitation_expired_or_used: 'La invitación venció o ya se usó. Pide una nueva invitación.',
  invalid_invitation: 'El enlace de invitación no es válido. Pide una nueva invitación.',
  invitation_not_found: 'Esa invitación ya no está pendiente.',
  invalid_email: 'Revisa el correo e inténtalo nuevamente.',
  member_not_found: 'Esa persona ya no forma parte del espacio.',
  device_not_found: 'Ese equipo ya no tiene acceso.',
  device_clock_invalid: 'La fecha u hora de este equipo no es correcta. Ajústala y vuelve a intentarlo.',
  network_error: 'No se pudo conectar con el espacio. Revisa tu conexión e inténtalo nuevamente.',
  invalid_response: 'El espacio no respondió como se esperaba. Inténtalo nuevamente en unos minutos.',
  auth_not_configured: 'El espacio todavía no admite cuentas con contraseña. Pide a la persona propietaria que lo actualice.',
  email_domain_not_allowed: 'Usa tu cuenta de Gmail o el correo de tu empresa.',
  locked: 'Confirma tu contraseña para continuar.',
  space_update_required: 'Este espacio necesita una actualización antes de seguir. La persona propietaria puede hacerla desde el aviso de arriba.',
  app_update_required: 'Este espacio usa una versión más nueva. Actualiza la aplicación para seguir trabajando en él.',
};

/** Texto de un código de error del espacio, o `undefined` si no es uno conocido. */
export const spaceErrorMessage = (code: string): string | undefined => ERROR_MESSAGES[code];

export class SpaceApiError extends Error {
  constructor(public readonly code: string, public readonly status = 0) {
    super(ERROR_MESSAGES[code] ?? GENERIC_ERROR);
    this.name = 'SpaceApiError';
  }
}

type DesktopApi = NonNullable<Window['desktopBridge']>;

/** El proceso principal usa la cuenta de la sesión: la interfaz no envía credenciales. */
async function invoke<T>(call: (api: DesktopApi) => Promise<T>): Promise<T> {
  const api = window.desktopBridge;
  if (!api) throw new Error(`Abre ${APP_NAME} en tu equipo para usar los espacios.`);
  try {
    return await call(api);
  } catch (error) {
    // Electron antepone el nombre del canal al mensaje del proceso principal.
    const message = error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '') : '';
    throw new Error(message || GENERIC_ERROR);
  }
}

async function run<T>(space: SpaceReference, operation: SpaceOperation, params?: Record<string, unknown>): Promise<T> {
  const result = await invoke((api) => api.runSpaceOperation({ key: space.key, operation, params }));
  if (!result.ok) throw new SpaceApiError(result.error ?? 'request_failed', result.status);
  return result.data as T;
}

export const listSpaces = () => invoke((api) => api.listSpaces());

export const getSpace = (space: SpaceReference) => run<SpaceDetails>(space, 'get-space');

export const listMembers = async (space: SpaceReference) =>
  (await run<{ members: SpaceMember[] }>(space, 'list-members')).members;

export const listInvitations = async (space: SpaceReference) =>
  (await run<{ invitations: SpaceInvitation[] }>(space, 'list-invitations')).invitations;

export const inviteMember = (space: SpaceReference, email: string) =>
  run<CreatedInvitation>(space, 'create-invitation', { email });

export const revokeInvitation = (space: SpaceReference, invitationId: string) =>
  run<null>(space, 'revoke-invitation', { invitationId });

export const removeMember = (space: SpaceReference, memberId: string) => run<null>(space, 'remove-member', { memberId });

export const setPublishPermission = (space: SpaceReference, memberId: string, canPublish: boolean) =>
  run<{ memberId: string; canPublish: boolean }>(space, 'set-publish', { memberId, canPublish });

export const removeDevice = (space: SpaceReference, deviceId: string) => run<null>(space, 'remove-device', { deviceId });

/** Enlace de un solo uso para que esa persona elija una contraseña nueva. Solo quien organiza. */
export async function createPasswordReset(space: SpaceReference, memberId: string): Promise<{ link: string; expiresAt?: number }> {
  const data = await run<string | { link?: string; expiresAt?: number }>(space, 'create-password-reset', { memberId });
  const link = typeof data === 'string' ? data : data?.link;
  if (!link) throw new SpaceApiError('invalid_response');
  return { link, expiresAt: typeof data === 'object' ? data?.expiresAt : undefined };
}

export async function joinSpace(invitationLink: string, displayName?: string) {
  const result = await invoke((api) => api.joinSpace({ invitationLink, displayName }));
  if (!result.ok) throw new SpaceApiError(result.error ?? 'request_failed');
  return result;
}

export async function leaveSpace(space: SpaceReference): Promise<void> {
  const result = await invoke((api) => api.leaveSpace({ key: space.key }));
  if (!result.ok) throw new SpaceApiError(result.error ?? 'request_failed');
}

export const forgetSpace = (space: SpaceReference) =>
  invoke((api) => api.forgetSpace({ key: space.key }));

export async function createSpace(input: { name: string; accountId: string; displayName?: string; allowAnother?: boolean }): Promise<SpaceReference> {
  const result = await invoke((api) => api.createSpace(input));
  if (!result.ok) {
    if (result.error) throw new SpaceApiError(result.error);
    throw new Error(result.message || GENERIC_ERROR);
  }
  return result.space;
}

export const getCloudflareStatus = () => invoke((api) => api.cloudflareStatus());

export const connectCloudflare = (switchAccount = false) =>
  invoke((api) => api.connectCloudflare({ switchAccount }));
