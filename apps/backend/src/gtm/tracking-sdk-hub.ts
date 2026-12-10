/**
 * Dónde NO va el SDK de tracking (decisiones del usuario, 2026-12-05): el SDK
 * vive solo en los contenedores con rol `builder` (constructor) CONFIRMADO por
 * una persona (gtm/container-roles.ts). Un contenedor de `tracking` (escucha
 * los eventos y los manda a GA4/Meta/etc.) nunca lo lleva; uno sin rol
 * confirmado tampoco, hasta que alguien elija qué hace. Además, la propiedad
 * tiene que admitir el estilo de etiquetado `sdk` (gtm/tagging-style.ts): un
 * constructor que solo usa etiquetas nativas de GTM responde `not-needed`.
 *
 * Es el ÚNICO punto de decisión de si el SDK se instala: lo aplican igual
 * `installAndPublishTrackingSdk`, `getTrackingSdkStatus`,
 * `ensureTrackingSdkInstalled` y la herramienta del chat.
 *
 * Este módulo solo ACOTA dónde se instala: nunca instala, borra ni publica
 * nada. Si un contenedor de tracking ya tiene el SDK publicado (por ejemplo,
 * se conectó antes de elegir su rol), se informa con `installed-on-hub` para
 * que la UI avise; quitarlo es un cambio normal que pasa por Pendientes y
 * Aprobación.
 */
import { getGtmClientForCredential, getProperty } from './client.js';
import { type TagPlacementPolicy } from './tag-placement-policy.js';
import { getSdkRoleGate } from './container-roles.js';
import type { ResolvedGtmCredential } from './credentials.js';

export type TrackingSdkHubStatus = { status: 'not-needed-hub' } | { status: 'installed-on-hub'; tagId: string };

/**
 * Lo que devuelve el SDK cuando no corresponde instalarlo: tracking, no
 * gestionado, sin rol confirmado o constructor solo nativo (`not-needed`).
 */
export type TrackingSdkRoleStatus =
  | TrackingSdkHubStatus
  | { status: 'not-managed' }
  | { status: 'role-not-confirmed' }
  | { status: 'not-needed' };

/** Motivo, sin tocar GTM, por el que el SDK no se instala. */
export type TrackingSdkBlockReason = 'not-needed-hub' | 'not-managed' | 'role-not-confirmed' | 'not-needed';

/** Mensajes para el modelo (tool del chat), uno por motivo. */
export const TRACKING_SDK_ROLE_MESSAGES = {
  'not-needed-hub':
    'Esta propiedad es un contenedor de tracking: recibe los eventos del contenedor constructor y no lleva el SDK de tracking. No hace falta instalarlo ni volver a intentarlo; sigue con la tarea.',
  'not-managed':
    'Esta propiedad está marcada como no gestionada: no lleva el SDK de tracking ni se crean tags en ella. No vuelvas a intentarlo.',
  'role-not-confirmed':
    'Todavía nadie confirmó qué hace este contenedor, así que el SDK no se instala. Pídele al usuario que lo elija en el detalle de la propiedad («¿Qué hace este contenedor?») y no vuelvas a intentarlo hasta entonces.',
  'not-needed':
    'Esta propiedad usa solo etiquetas nativas de GTM: no lleva el SDK de tracking. No hace falta instalarlo ni volver a intentarlo; arma los eventos con el estilo nativo.',
} as const satisfies Record<TrackingSdkBlockReason, string>;

/**
 * Motivo por el que no se instala, sin tocar GTM; `null` si es un constructor
 * confirmado que admite el estilo `sdk`.
 */
export async function getSdkRoleBlockReason(propertyAlias: string): Promise<TrackingSdkBlockReason | null> {
  const gate = await getSdkRoleGate(propertyAlias);
  if (gate === 'install') return null;
  if (gate === 'tracking') return 'not-needed-hub';
  if (gate === 'unmanaged') return 'not-managed';
  if (gate === 'native-only') return 'not-needed';
  return 'role-not-confirmed';
}

/**
 * ¿El receptor tiene publicado el tag del SDK? Mismo criterio que
 * `getTrackingSdkStatus`: el `trackingSdkTagId` guardado al publicarlo y la
 * versión publicada real. Sin `trackingSdkTagId` no se consulta GTM. Ante un
 * error de lectura se asume que no (nunca bloquea).
 */
export async function findTrackingSdkLiveOnHub(
  propertyAlias: string,
  credential?: ResolvedGtmCredential
): Promise<string | null> {
  const property = await getProperty(propertyAlias);
  const tagId = property.trackingSdkTagId;
  if (!tagId) return null;
  const liveVersion = await getGtmClientForCredential(credential).getLiveVersion(property).catch(() => null);
  return (liveVersion?.tag ?? []).some((tag) => tag.tagId === tagId) ? tagId : null;
}

/**
 * `null` si la propiedad es un constructor confirmado que admite `sdk` (el
 * flujo normal sigue); si no, su estado del SDK. Solo el caso tracking lee GTM (y solo si
 * hay un `trackingSdkTagId` guardado), para avisar si ya lo tiene publicado.
 */
export async function getTrackingSdkRoleStatus(
  propertyAlias: string,
  credential?: ResolvedGtmCredential
): Promise<TrackingSdkRoleStatus | null> {
  const reason = await getSdkRoleBlockReason(propertyAlias);
  if (reason === null) return null;
  if (reason !== 'not-needed-hub') return { status: reason };
  const liveTagId = await findTrackingSdkLiveOnHub(propertyAlias, credential);
  return liveTagId ? { status: 'installed-on-hub', tagId: liveTagId } : { status: 'not-needed-hub' };
}

/** Receptores de la política recién guardada que ya tienen el SDK publicado (aviso, nunca bloquea el guardado). */
export async function listHubsWithLiveTrackingSdk(
  policy: TagPlacementPolicy,
  resolveCredential: (alias: string) => Promise<ResolvedGtmCredential>
): Promise<string[]> {
  if (policy.mode !== 'split_by_type') return [];
  const hubs = policy.pairs.map((pair) => pair.listenerProperty).filter(Boolean);
  const found = await Promise.all(
    hubs.map(async (alias) => {
      try {
        return (await findTrackingSdkLiveOnHub(alias, await resolveCredential(alias))) ? alias : null;
      } catch {
        return null;
      }
    })
  );
  return found.filter((alias): alias is string => alias !== null);
}
