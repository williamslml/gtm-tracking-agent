/**
 * Cómo está etiquetado hoy el contenedor de una propiedad (solo lectura):
 * analiza la versión publicada con `analyzeTaggingStyle` y la acompaña de los
 * estilos que la propiedad admite. Lo usan la ruta de sugerencia del detalle
 * de la propiedad y la herramienta `gtm_detect_tagging_style` del chat.
 */
import { getGtmClientForCredential, getProperty } from './client.js';
import type { ResolvedGtmCredential } from './credentials.js';
import { analyzeTaggingStyle, taggingStylesOf, type TaggingStyle, type TaggingStyleAnalysis } from './tagging-style.js';
import { childLogger } from '../lib/logger.js';

const log = childLogger('gtm.tagging-style');

export interface TaggingStyleDetection extends TaggingStyleAnalysis {
  /** Estilos que la propiedad admite hoy (lo guardado, no la sugerencia). */
  allowedStyles: TaggingStyle[];
  /** `false` si no se pudo leer la versión publicada (contenedor sin publicar o sin acceso). */
  liveVersionRead: boolean;
}

export async function detectTaggingStyle(
  propertyAlias: string,
  credential?: ResolvedGtmCredential
): Promise<TaggingStyleDetection> {
  const property = await getProperty(propertyAlias);
  const client = getGtmClientForCredential(credential);
  let liveVersionRead = true;
  const version = await client.getLiveVersion(property).catch((error: unknown) => {
    // Un contenedor sin ninguna versión publicada no tiene nada que analizar:
    // se responde la sugerencia por defecto en vez de fallar.
    log.info({ propertyAlias, err: error }, 'no se pudo leer la versión publicada para detectar el estilo');
    liveVersionRead = false;
    return {};
  });
  return { ...analyzeTaggingStyle(version), allowedStyles: taggingStylesOf(property), liveVersionRead };
}
