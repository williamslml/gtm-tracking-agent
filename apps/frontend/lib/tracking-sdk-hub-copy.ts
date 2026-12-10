/**
 * Textos para los contenedores que no llevan el SDK de tracking (receptor,
 * no gestionado o solo etiquetas directas) (ver apps/backend/src/gtm/tracking-sdk-hub.ts). Compartidos por el
 * detalle de la propiedad y el aviso al guardar la separación por tipo.
 */
export const HUB_SDK_NOT_NEEDED = 'No aplica: esta propiedad tiene el rol distribuidor y recibe los eventos del constructor.';

export const SDK_NOT_MANAGED = 'No aplica: esta propiedad está marcada como no gestionada.';

export const SDK_NATIVE_ONLY = 'No aplica: esta propiedad usa solo el estilo Nativo de GTM.';

export const HUB_SDK_INSTALLED =
  'Esta propiedad recibe los eventos del constructor, pero tiene el SDK publicado. Conviene quitarlo para no duplicar eventos.';

export const HUB_SDK_REMOVAL_HELP =
  'Pídele al chat que quite el tag del SDK de este contenedor. El cambio pasa por Pendientes y Aprobación como cualquier otro; no se quita solo.';

export function hubSdkSaveWarning(aliases: string[]): string {
  const list = aliases.join(', ');
  return aliases.length === 1
    ? `${list} recibe los eventos del constructor y tiene el SDK publicado. Quítalo desde el chat; el cambio pasa por Aprobación.`
    : `${list} reciben los eventos del constructor y tienen el SDK publicado. Quítalo desde el chat; el cambio pasa por Aprobación.`;
}
