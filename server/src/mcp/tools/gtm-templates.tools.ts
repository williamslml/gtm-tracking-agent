/**
 * Herramientas gtm_* de plantillas de la galería, estado de plataformas y SDK de tracking.
 */
import { getGtmClient, getProperty } from '../../gtm/client.js';
import {
  listContainerTemplates,
  installGalleryTemplate,
  toContainerTemplateInfo,
  type ContainerTemplateInfo,
  type EnsureTemplateInstalledResult,
} from '../../gtm/template-install.js';
import { assertPlatformConsent, recordGalleryTemplateId } from '../../gtm/platform-consents.js';
import { getPlatformsStatus, type PlatformStatus } from '../../gtm/platform-status.js';
import {
  baseHasOwnGalleryTemplate,
  galleryRefFor,
  getPlatformSpec,
  platformNeedsGalleryTemplate,
} from '../../gtm/platform-catalog.js';
import { recordAgentEntity } from '../../gtm/attribution.js';
import { AppError } from '../../lib/errors.js';
import { childLogger } from '../../lib/logger.js';

const log = childLogger('mcp.gtm.tools');

// --- SDK de tracking (ver sdk/README.md) ---

/**
 * Plantillas de la galería instaladas en el workspace (Meta, TikTok, Clarity…). Solo lectura: sirve para
 * saber si la plataforma ya está lista antes de crear su tag, que lleva el `type` de la plantilla
 * instalada.
 */
export async function gtm_list_templates(propertyAlias: string, workspaceId: string): Promise<ContainerTemplateInfo[]> {
  return listContainerTemplates(propertyAlias, workspaceId);
}

/**
 * Instala (si falta) la plantilla **de la galería** de una plataforma y la registra como entidad
 * gestionada.
 *
 * El control de seguridad vive aquí: exige el consentimiento registrado para esa plataforma en esa
 * propiedad, porque `import_from_gallery` con `acknowledgePermissions: true` mete código de terceros en el
 * contenedor. Nunca se adivina `owner`/`repository`: si no vienen, o no hay consentimiento, falla cerrado.
 */
export async function gtm_ensure_template_installed(
  propertyAlias: string,
  workspaceId: string,
  platform: string,
  galleryOwner?: string,
  galleryRepository?: string
): Promise<EnsureTemplateInstalledResult> {
  const consent = await assertPlatformConsent(propertyAlias, platform);
  // El consentimiento vale para las plantillas del catálogo, no para cualquiera
  // que nombre quien llama. La revisión también la decide el catálogo.
  const catalog = getPlatformSpec(platform);
  const allowed =
    catalog && platformNeedsGalleryTemplate(catalog)
      ? [galleryRefFor(catalog, 'event'), galleryRefFor(catalog, 'base')].filter((item) => item !== undefined)
      : [];
  const same = (left: string, right: string) => left.toLowerCase() === right.toLowerCase();
  const wantedOwner = galleryOwner ?? consent.galleryOwner;
  const wantedRepository = galleryRepository ?? consent.galleryRepository;
  const ref =
    wantedOwner && wantedRepository
      ? allowed.find((item) => same(item.owner, wantedOwner) && same(item.repository, wantedRepository))
      : allowed[0];
  if (!ref) {
    throw new AppError(
      'VALIDATION_ERROR',
      allowed.length === 0
        ? `"${platform}" no usa una plantilla de la galería.`
        : `Para "${platform}" solo se instalan estas plantillas: ${allowed.map((item) => `${item.owner}/${item.repository}`).join(', ')}.`
    );
  }

  // Igual que en `resolveGalleryTagType`: un solo id por conexión solo sirve
  // como criterio de detección cuando la plataforma usa UNA plantilla para todo
  // (en TikTok la base y los eventos usan plantillas distintas).
  const spec = getPlatformSpec(platform);
  const singleTemplate = spec ? !baseHasOwnGalleryTemplate(spec) : true;
  const result = await installGalleryTemplate(propertyAlias, workspaceId, {
    owner: ref.owner,
    repository: ref.repository,
    sha: ref.sha,
    ...(singleTemplate && consent.galleryTemplateId ? { galleryTemplateId: consent.galleryTemplateId } : {}),
  });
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
    { propertyAlias, platform, templateId: result.template.templateId, consentedBy: consent.consentedBy },
    'plantilla de plataforma asegurada'
  );
  return result;
}

interface TemplateParameter {
  type?: string;
  name?: string;
  subParams?: TemplateParameter[];
  radioItems?: TemplateParameter[];
}

/** Los grupos y los rótulos no guardan un valor; las columnas de una tabla van dentro de su campo. */
const declaredNames = (parameters: TemplateParameter[]): string[] =>
  parameters.flatMap((item) => [
    ...(item.name && item.type !== 'GROUP' && item.type !== 'LABEL' ? [item.name] : []),
    ...declaredNames([...(item.subParams ?? []), ...(item.radioItems ?? [])]),
  ]);

/**
 * Nombres de los campos, sin ejecutar nada: los de la sección de parámetros y, si no se puede leer, los que el
 * código toma de `data` menos las respuestas a GTM (`gtmOnSuccess`, `gtmOnFailure`).
 */
function templateFields(templateData: string): string[] {
  const section = /^___TEMPLATE_PARAMETERS___\s*$([\s\S]*?)(?=^___[A-Z_]+___\s*$|(?![\s\S]))/m.exec(templateData);
  if (section) {
    try {
      return declaredNames(JSON.parse(section[1]!) as TemplateParameter[]);
    } catch {
      // Sección que no es JSON: se lee el código.
    }
  }
  return [...templateData.matchAll(/\bdata\.(?!gtmOn)([A-Za-z_$][\w$]*)/g)].map((match) => match[1]!);
}

/**
 * Detalle de una plantilla instalada, con su `templateData`: la definición real de sus campos (`fields`),
 * lo único que dice cómo se llama cada campo al crear un tag de esa plantilla. Solo lectura.
 */
export async function gtm_get_template(
  propertyAlias: string,
  workspaceId: string,
  templateId: string
): Promise<{ templateId: string; name: string; gallery: ContainerTemplateInfo | null; fields: string[] }> {
  const client = getGtmClient();
  const property = await getProperty(propertyAlias);
  const template = await client.getTemplate(property, workspaceId, templateId);
  const info = toContainerTemplateInfo(template);

  const fields = [...new Set(templateFields(template.templateData ?? ''))].sort();

  return { templateId: info.templateId || templateId, name: info.name, gallery: info, fields };
}

/**
 * Estado por plataforma de destino (solo lectura): consentimiento, plantilla instalada y tag base creado o
 * publicado. Se consulta antes de crear tags de una plataforma.
 */
export async function gtm_get_platform_status(propertyAlias: string, workspaceId: string): Promise<PlatformStatus[]> {
  return getPlatformsStatus(propertyAlias, workspaceId);
}
