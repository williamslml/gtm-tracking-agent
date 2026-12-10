import type { CloudflareStatus, JoinResult, SpaceOperation, SpaceReference, SpaceResult } from './space-client';
import type { DetectedSpace } from './space-lifecycle';
import type { SdkUpdateResult, SdkUpdateStatus } from './sdk-update';
import type { SpaceRollbackResult, SpaceUpdateResult, SpaceUpdateStatus } from './space-update';

/** Motivos con los que el proceso principal rechaza una operación de la cuenta. */
export type IdentityErrorCode =
  | 'invalid_credentials'
  | 'try_later'
  | 'network_error'
  | 'email_domain_not_allowed'
  | (string & {});

export type IdentityFailure = { ok: false; error: IdentityErrorCode; retryAfterSeconds?: number };
export type IdentityResult<T extends object = object> = ({ ok: true } & T) | IdentityFailure;

/** Aviso de la cuenta: su contraseña de un espacio se cambió con un enlace de quien organiza o con una invitación nueva. */
export interface AccountNotice {
  id: string;
  kind: 'password_reset' | 'reinvited';
  /** Segundos desde epoch. */
  createdAt: number;
  by: { email: string | null; displayName: string | null };
  spaceName: string;
}

export interface AccountNotices {
  notices: AccountNotice[];
  /** Espacios a los que se llevó la contraseña nueva, y los que siguen con la anterior. */
  passwordStatus: { updated: Array<{ name: string }>; stale: Array<{ name: string }> };
}

export interface IdentitySession {
  account: { email: string; displayName: string | null } | null;
  /** Si el proceso principal tiene la clave de la cuenta en memoria (crear o unirse a un espacio la necesita). */
  unlocked: boolean;
}

export interface DesktopIdentityApi {
  session: () => Promise<IdentitySession>;
  signIn: (input: { email: string; password: string; remember?: boolean }) => Promise<IdentityResult<{ spaces: number }>>;
  signUp: (input: { email: string; password: string }) => Promise<IdentityResult>;
  unlock: (input: { password: string }) => Promise<IdentityResult>;
  setProfile: (input: { displayName: string }) => Promise<IdentityResult | void>;
  acceptInvitation: (input: { link: string; email: string; password: string; displayName: string }) => Promise<IdentityResult<{ space?: SpaceReference }>>;
  resetPassword: (input: { link: string; password: string }) => Promise<IdentityResult>;
  notices: () => Promise<AccountNotices>;
  dismissNotices: () => Promise<IdentityResult>;
  /** Lleva la contraseña actual a los espacios que siguen con la anterior, que hay que escribir. */
  updateOldPassword: (input: { password: string }) => Promise<IdentityResult<{ updated: number; stale: number }>>;
  signOut: () => Promise<void>;
  /** Token local para el backend (vence a los 10 minutos). */
  token: () => Promise<string>;
  /** Atestación firmada de un espacio de esta cuenta, para asociarlo a una propiedad (el origen lo resuelve el proceso principal). */
  spaceAttestation: (input: { key: string }) => Promise<string>;
}

/** Conversación tal como la guarda el chat (`StoredConversation`), cifrada en el proceso principal antes de salir del equipo. */
export interface DesktopChatConversation {
  id: string;
  title: string;
  messages: unknown[];
  handledPickIds: string[];
  createdAt: number;
  updatedAt: number;
  reopenedAt?: number;
  changedAt?: number;
}

/**
 * Motivos del historial privado: `signed_out`, `locked` (falta la contraseña en
 * memoria y no hay copia de la clave) y `no_space` no se muestran; `unavailable`
 * y `access_revoked` sí, con «Reintentar». `too_large` deja la conversación solo en este equipo.
 */
export type DesktopChatSyncError = 'signed_out' | 'locked' | 'no_space' | 'unavailable' | 'access_revoked' | 'too_large' | (string & {});

export interface DesktopChatsApi {
  status: () => Promise<
    | { ok: true; state: 'ready'; syncId: string; notice: 'history_reset' | null }
    | { ok: true; state: Exclude<DesktopChatSyncError, 'too_large'> }>;
  /** Cambios desde `since`; si `syncId` no es el actual, entrega todo con `restarted: true`. */
  pull: (input?: { since?: string; syncId?: string }) => Promise<
    | { ok: true; syncId: string; next: string; restarted: boolean; conversations: DesktopChatConversation[];
        deleted: Array<{ id: string; updatedAt: number }>; unreadable: number; notice: 'history_reset' | null }
    | { ok: false; error: DesktopChatSyncError }>;
  push: (conversation: DesktopChatConversation) => Promise<{ ok: true; applied: boolean } | { ok: false; error: DesktopChatSyncError }>;
  remove: (input: { id: string; deletedAt: number }) => Promise<{ ok: true; applied: boolean } | { ok: false; error: DesktopChatSyncError }>;
}

declare global {
  interface Window {
    desktopBridge?: {
      isDesktop: true;
      version: string;
      setTitleBarTheme: (theme: 'light' | 'dark') => void;
      getPendingInvitation: () => Promise<string | null>;
      clearPendingInvitation: (invitation: string) => Promise<void>;
      onInvitationReceived: (callback: () => void) => () => void;
      identity: DesktopIdentityApi;
      /** Historial de chat privado, sincronizado entre los equipos de la persona y cifrado de punta a punta. */
      chats?: DesktopChatsApi;
      // Los canales de espacios usan la cuenta de la sesión: no reciben token.
      cloudflareStatus: () => Promise<CloudflareStatus>;
      connectCloudflare: (input: { switchAccount?: boolean }) => Promise<CloudflareStatus>;
      listSpaces: () => Promise<SpaceReference[]>;
      createSpace: (input: { name: string; accountId: string; displayName?: string; allowAnother?: boolean }) => Promise<
        { ok: true; space: SpaceReference } | { ok: false; message?: string; error?: string }>;
      /** Qué hay ya en la cuenta de Cloudflare, y qué hacer con ello (lib/space-lifecycle.ts). */
      spaceLifecycle?: {
        detect: (input: { accountId: string }) => Promise<
          { ok: true; spaces: DetectedSpace[]; foreignComplete: number; foreignPartial: number; directoryAvailable: boolean }
          | { ok: false; error?: string; message?: string }>;
        connect: (input: { accountId: string; resourceName: string }) => Promise<{ ok: true; space: SpaceReference } | { ok: false; error?: string; message?: string }>;
        resume: (input: { accountId: string; resourceName: string; displayName?: string }) => Promise<{ ok: true; space: SpaceReference } | { ok: false; error?: string; message?: string }>;
        remove: (input: { accountId: string; resourceName: string; confirmName: string }) => Promise<{ ok: true } | { ok: false; error?: string; message?: string }>;
      };
      joinSpace: (input: { invitationLink: string; displayName?: string }) => Promise<JoinResult>;
      leaveSpace: (input: { key: string }) => Promise<{ ok: boolean; error?: string }>;
      forgetSpace: (input: { key: string }) => Promise<void>;
      runSpaceOperation: (input: { key: string; operation: SpaceOperation; params?: Record<string, unknown> }) => Promise<SpaceResult>;
      /** Registra en el espacio la clave pública con la que este equipo firma los enlaces de QA (lib/qa-signing-key.ts). */
      registerQaKey?: (input: { key: string }) => Promise<{ ok: true; keyId: string } | { ok: false; error?: string }>;
      /** Versión del servicio del espacio y su actualización (lib/space-update.ts). */
      spaceUpdate?: {
        check: (input: { key: string }) => Promise<SpaceUpdateStatus | { ok: false; error: string }>;
        apply: (input: { key: string }) => Promise<SpaceUpdateResult>;
        setAuto: (input: { key: string; auto: boolean }) => Promise<{ auto: boolean }>;
        rollback: (input: { key: string }) => Promise<SpaceRollbackResult>;
      };
      /** Versión del SDK que sirve el espacio y «Actualizar SDK» (lib/sdk-update.ts). */
      sdkUpdate?: {
        status: (input: { key: string }) => Promise<SdkUpdateStatus>;
        apply: (input: { key: string; version: string }) => Promise<SdkUpdateResult>;
      };
    };
  }
}
