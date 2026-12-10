/**
 * Herramientas gtm_* de plantillas de la galería, estado de plataformas y SDK de tracking.
 */
import { getGtmClientForCredential, getProperty } from '../../gtm/client.js';
import { type ResolvedGtmCredential } from '../../gtm/credentials.js';
import { ensureTrackingSdkInstalled, type EnsureTrackingSdkInstalledResult } from '../../gtm/tracking-sdk-install.js';
import { getSdkRoleBlockReason, TRACKING_SDK_ROLE_MESSAGES, type TrackingSdkBlockReason } from '../../gtm/tracking-sdk-hub.js';
import { listContainerTemplates, installGalleryTemplate, toContainerTemplateInfo, type ContainerTemplateInfo, type EnsureTemplateInstalledResult } from '../../gtm/template-install.js';
import { assertPlatformConsent, recordGalleryTemplateId } from '../../gtm/platform-consents.js';
import { getPlatformsStatus, type PlatformStatus } from '../../gtm/platform-status.js';
import { baseHasOwnGalleryTemplate, getPlatformSpec } from '../../gtm/platform-catalog.js';
import { recordAgentEntity } from '../../gtm/attribution.js';
import { AppError } from '../../lib/errors.js';
import { childLogger } from '../../lib/logger.js';

const log = childLogger('mcp.gtm.tools');

// --- SDK de tracking (ver ARCHITECTURE.md 7.7, sdk/README.md) ---

/**
 * Plantillas oficiales de GTM (galería) instaladas en el workspace — Meta,
 * TikTok, Bing/UET, Clarity, etc. Solo lectura: sirve para saber si la
 * plataforma ya está lista antes de crear su tag (el tag de una plataforma de
 * galería lleva el `type` de la plantilla instalada). Ver ARCHITECTURE.md 12.8.
 */
export async function gtm_list_templates(
  propertyAlias: string,
  workspaceId: string,
  credential?: ResolvedGtmCredential
): Promise<ContainerTemplateInfo[]> {
  return listContainerTemplates(propertyAlias, workspaceId, credential);
}

/**
 * Instala (si falta) la plantilla **oficial de la galería** de una plataforma
 * y la registra como entidad gestionada. Ver ARCHITECTURE.md 12.8.
 *
 * El gate de seguridad vive acá: exige consentimiento registrado
 * (`platform_consents`) para esa plataforma en esa propiedad — porque
 * `import_from_gallery` con `acknowledgePermissions: true` mete código de
 * terceros en el contenedor del cliente. Nunca se adivina `owner`/`repository`:
 * si no vienen, o no hay consentimiento, falla cerrado.
 */
export async function gtm_ensure_template_installed(
  propertyAlias: string,
  workspaceId: string,
  platform: string,
  galleryOwner?: string,
  galleryRepository?: string,
  gallerySha?: string,
  credential?: ResolvedGtmCredential
): Promise<EnsureTemplateInstalledResult> {
  const consent = await assertPlatformConsent(propertyAlias, platform);
  // Las coordenadas de la galería se resuelven así: lo que pase el llamador
  // (verificado por el import) o lo que quedó guardado con el consentimiento.
  // Nunca se inventan ni se hardcodean en el catálogo.
  const owner = galleryOwner ?? consent.galleryOwner ?? '';
  const repository = galleryRepository ?? consent.galleryRepository ?? '';
  if (!owner || !repository) {
    throw new AppError(
      'VALIDATION_ERROR',
        `Falta el owner/repository de la plantilla oficial de "${platform}". No se adivinan: vienen de la galería de GTM y quedan guardados con el consentimiento al instalarla la primera vez.`
    );
  }

  // Igual que en `resolveGalleryTagType`: un solo id por conexión sólo sirve
  // como criterio de detección cuando la plataforma usa UNA plantilla para todo
  // (en TikTok la base y los eventos usan plantillas distintas).
  const spec = getPlatformSpec(platform);
  const singleTemplate = spec ? !baseHasOwnGalleryTemplate(spec) : true;
  const result = await installGalleryTemplate(
    propertyAlias,
    workspaceId,
    {
      owner,
      repository,
      sha: gallerySha,
      ...(singleTemplate && consent.galleryTemplateId ? { galleryTemplateId: consent.galleryTemplateId } : {}),
    },
    credential
  );
  if (!result.alreadyExisted) {
    await recordAgentEntity(propertyAlias, 'template', result.template.templateId);
  }
  if (
    singleTemplate &&
    result.template.galleryTemplateId &&
    consent.galleryTemplateId !== result.template.galleryTemplateId
  ) {
    // Guardar el id de la galería hace que la próxima detección no dependa de
    // owner/repository (que cambian si el autor mueve el repositorio).
    await recordGalleryTemplateId(propertyAlias, platform, result.template.galleryTemplateId);
  }
  log.info(
    { propertyAlias, platform, templateId: result.template.templateId, consentedBy: consent.consentedByUserId },
    'plantilla de plataforma asegurada'
  );
  return result;
}

/**
 * Detalle de una plantilla instalada, con su `templateData` — la definición
 * real de sus campos (`fields`), que es lo único que dice cómo se llama cada
 * campo al crear un tag de esa plantilla. Sin esto, crear un tag de
 * Meta/TikTok/Bing/Clarity sería a ciegas (ver ARCHITECTURE.md 12.8: nunca se
 * inventan los campos de una plantilla). Solo lectura.
 */
export async function gtm_get_template(
  propertyAlias: string,
  workspaceId: string,
  templateId: string,
  credential?: ResolvedGtmCredential
): Promise<{ templateId: string; name: string; gallery: ContainerTemplateInfo | null; fields: string[] }> {
  const client = getGtmClientForCredential(credential);
  const property = await getProperty(propertyAlias);
  const template = await client.getTemplate(property, workspaceId, templateId);
  const info = toContainerTemplateInfo(template);

  // `templateData` es el JS de la plantilla (sandbox): lo único que extraemos
  // son los NOMBRES de sus campos declarados (`data.foo`), que es lo que hace
  // falta para armar el tag. Nunca se evalúa ni se ejecuta nada de acá.
  const templateData = template.templateData ?? '';
  const fields = Array.from(new Set([...templateData.matchAll(/\bdata\.([A-Za-z_$][\w$]*)/g)].map((m) => m[1]))).sort();

  return { templateId: info.templateId || templateId, name: info.name, gallery: info, fields };
}

/**
 * Estado por plataforma de destino (sólo lectura): consentimiento, plantilla
 * oficial instalada y etiqueta base creada/publicada. Es lo que muestra el
 * panel de detalles de la propiedad y lo que el agente consulta antes de crear
 * tags de una plataforma (ver ARCHITECTURE.md 12.8).
 */
export async function gtm_get_platform_status(
  propertyAlias: string,
  workspaceId: string,
  credential?: ResolvedGtmCredential
): Promise<PlatformStatus[]> {
  return getPlatformsStatus(propertyAlias, workspaceId, credential);
}

/**
 * El SDK va solo en contenedores con rol `builder` confirmado que admiten el
 * estilo `sdk` (decisiones del usuario, 2026-12-05, ver
 * gtm/tracking-sdk-hub.ts): en cualquier otro caso
 * se responde sin tocar GTM, con un mensaje que le dice al modelo que no lo
 * reintente.
 */
export async function gtm_ensure_tracking_sdk_installed(
  propertyAlias: string,
  workspaceId: string,
  credential?: ResolvedGtmCredential
): Promise<
  | EnsureTrackingSdkInstalledResult
  | { installed: false; reason: TrackingSdkBlockReason; message: string }
> {
  const blocked = await getSdkRoleBlockReason(propertyAlias);
  if (blocked) {
    return { installed: false, reason: blocked, message: TRACKING_SDK_ROLE_MESSAGES[blocked] };
  }
  return ensureTrackingSdkInstalled(propertyAlias, workspaceId, credential);
}
