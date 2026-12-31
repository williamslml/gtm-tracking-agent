/**
 * Dónde NO va el SDK de tracking: vive solo en los contenedores con rol `builder` (constructor) CONFIRMADO
 * por una persona (gtm/container-roles.ts). Uno distribuidor (escucha los eventos y los manda a GA4 o
 * Meta) nunca lo lleva; uno sin rol confirmado tampoco, hasta que alguien elija qué hace. Además, la
 * propiedad tiene que admitir el estilo `sdk` (gtm/tagging-style.ts): un constructor que solo usa tags
 * nativos de GTM responde `not-needed`.
 *
 * Es el ÚNICO punto de decisión de si el SDK se instala. Solo ACOTA dónde: nunca instala, borra ni publica
 * nada.
 */
import { readLiveVersion } from '../catalog/published.js';
import { childLogger } from '../lib/logger.js';
import { getSdkRoleGate } from './container-roles.js';
import { isSdkInstallTag } from './tagging-style.js';

const log = childLogger('gtm.tracking-sdk-hub');

/** Motivo, sin tocar GTM, por el que el SDK no se instala. */
export type TrackingSdkBlockReason = 'not-needed-hub' | 'not-managed' | 'role-not-confirmed' | 'not-needed';

/** Mensajes para el modelo, uno por motivo. */
export const TRACKING_SDK_ROLE_MESSAGES = {
  'not-needed-hub':
    'Esta propiedad es un contenedor de tracking: recibe los eventos del contenedor constructor y no lleva el SDK de tracking. No hace falta instalarlo ni volver a intentarlo; sigue con la tarea.',
  'not-managed':
    'Esta propiedad está marcada como no gestionada: no lleva el SDK de tracking ni se crean tags en ella. No vuelvas a intentarlo.',
  'role-not-confirmed':
    'Todavía nadie confirmó qué hace este contenedor, así que el SDK no se instala. Pregúntale a la persona y confírmalo con gtm_confirm_container_roles.',
  'not-needed':
    'Esta propiedad usa solo tags nativos de GTM: no lleva el SDK de tracking. No hace falta instalarlo ni volver a intentarlo; arma los eventos con el estilo nativo.',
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

const WHY_NOT: Partial<Record<TrackingSdkBlockReason, string>> = {
  'not-needed-hub': 'es un contenedor distribuidor',
  'not-managed': 'el plugin no lo gestiona',
  'not-needed': 'solo usa tags nativos',
};

/**
 * Propiedades cuyo contenedor publicado sigue cargando el SDK aunque ya no le corresponde. Solo avisa:
 * quitarlo exige publicar, y eso lo hace una persona. Sin roles confirmados todavía no se sabe si sobra.
 */
export async function publishedSdkWarnings(aliases: readonly string[]): Promise<string[]> {
  const warnings = await Promise.all(
    aliases.map(async (alias) => {
      const reason = await getSdkRoleBlockReason(alias);
      const why = reason && WHY_NOT[reason];
      if (!why) return [];
      try {
        const live = await readLiveVersion(alias);
        if (!(live?.tag ?? []).some((tag) => isSdkInstallTag(tag) && tag.paused !== true)) return [];
      } catch (error) {
        log.warn({ err: error, propertyAlias: alias }, 'no se pudo leer lo publicado para revisar el SDK');
        return [
          `No se pudo leer lo publicado en "${alias}" para saber si todavía carga el SDK de tracking. Revísalo con gtm_get_sdk_status.`,
        ];
      }
      return [
        `"${alias}" sigue cargando el SDK de tracking en lo publicado y ya no le corresponde: ${why}. Cuando ningún evento dependa de él, quita ese tag y publica una versión nueva en Google Tag Manager.`,
      ];
    })
  );
  return warnings.flat();
}
