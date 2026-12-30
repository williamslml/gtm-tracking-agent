/**
 * Plantillas de la galería de GTM para las plataformas que no son nativas de Google (Meta, TikTok,
 * Clarity, LinkedIn, X).
 *
 * Dos reglas que este módulo hace cumplir:
 *
 * 1. **Nunca escribimos plantillas propias**: solo se instalan las de la galería
 *    (`workspaces.templates.import_from_gallery`). El tag resultante lleva el `type` que define la
 *    plantilla, nunca un `cvt_` nuestro.
 * 2. **Detección antes de instalar**: se busca por `galleryReference.owner` y
 *    `galleryReference.repository`, no por nombre, y se registra el `sha` que devuelve GTM. Es
 *    idempotente: si ya está, no se toca la galería.
 */
import { getGtmClient, getProperty } from './client.js';
import { AppError } from '../lib/errors.js';
import { childLogger } from '../lib/logger.js';

const log = childLogger('gtm.template-install');

/** Una plantilla del workspace, reducida a lo que el flujo de destinos necesita. */
export interface ContainerTemplateInfo {
  templateId: string;
  name: string;
  galleryOwner: string | null;
  galleryRepository: string | null;
  /** Revisión instalada (se registra; nunca se inventa). */
  gallerySha: string | null;
  /** Alguien editó su código en GTM: ya no es el de esa revisión. */
  modified: boolean;
  /** Permite reconocer de qué plataforma es sin depender del nombre visible. */
  galleryHost: string | null;
  /**
   * Id de la plantilla EN LA GALERÍA (`galleryReference.galleryTemplateId`, el
   * que GTM genera en la primera sincronización y mantiene aunque la plantilla
   * se actualice). Es el que define el `type` del tag que usa esa plantilla:
   * `cvt_<galleryTemplateId>` (ver `galleryTemplateTagType` en
   * `platform-catalog.ts`). No confundir con `templateId`, que es el id de la
   * plantilla DENTRO del contenedor: un tag de tipo `cvt_<templateId>` no
   * existe en GTM.
   */
  galleryTemplateId: string | null;
}

export interface GalleryTemplateRef {
  /** `owner` de la galería (ej. el vendor de la plataforma). */
  owner: string;
  /** `repository` de la galería. */
  repository: string;
  /** Revisión exacta; si se omite, GTM instala la última. */
  sha?: string;
  /**
   * Id de la plantilla EN LA GALERÍA, cuando ya lo conocemos (se guardó al
   * instalarla la primera vez). Es el criterio de detección MÁS estable: GTM lo
   * mantiene aunque el autor mueva el repositorio (ver `galleryTemplateId` en
   * `ContainerTemplateInfo`).
   */
  galleryTemplateId?: string | null;
}

export function toContainerTemplateInfo(template: {
  templateId?: string | null;
  name?: string | null;
  galleryReference?: {
    owner?: string | null;
    repository?: string | null;
    version?: string | null;
    host?: string | null;
    galleryTemplateId?: string | null;
    isModified?: boolean | null;
  } | null;
}): ContainerTemplateInfo {
  return {
    templateId: template.templateId ?? '',
    name: template.name ?? '',
    galleryOwner: template.galleryReference?.owner ?? null,
    galleryRepository: template.galleryReference?.repository ?? null,
    gallerySha: template.galleryReference?.version ?? null,
    modified: template.galleryReference?.isModified === true,
    galleryHost: template.galleryReference?.host ?? null,
    galleryTemplateId: template.galleryReference?.galleryTemplateId ?? null,
  };
}

/**
 * ¿Está instalada esa plantilla de la galería?
 *
 * Primero por `galleryTemplateId` (si lo conocemos: sobrevive a que el autor
 * mueva el repositorio, porque GTM lo mantiene a través de los redirects de la
 * galería) y si no por `owner`+`repository`, nunca por nombre.
 */
export function findInstalledTemplate(
  templates: ContainerTemplateInfo[],
  ref: { owner: string; repository: string; galleryTemplateId?: string | null }
): ContainerTemplateInfo | null {
  if (ref.galleryTemplateId) {
    const byId = templates.find((template) => template.galleryTemplateId === ref.galleryTemplateId);
    if (byId) return byId;
  }
  const owner = ref.owner.toLowerCase();
  const repository = ref.repository.toLowerCase();
  return (
    templates.find(
      (template) =>
        (template.galleryOwner ?? '').toLowerCase() === owner &&
        (template.galleryRepository ?? '').toLowerCase() === repository
    ) ?? null
  );
}

/** Con una revisión fijada en el catálogo, solo se usa ese código: es el que se revisó. */
export function assertPinnedRevision(
  template: ContainerTemplateInfo,
  sha: string | undefined,
  origin: 'existing' | 'just-installed' = 'existing'
): void {
  if (!sha || (template.gallerySha === sha && !template.modified)) return;
  const found = template.modified
    ? 'con cambios hechos a mano'
    : `con otra revisión (${template.gallerySha ?? 'desconocida'})`;
  throw new AppError(
    'VALIDATION_ERROR',
    origin === 'existing'
      ? `La plantilla "${template.name}" ya está en el contenedor ${found} y el plugin solo usa la revisión ${sha}, así que no se usó. Si ningún tag depende de ella, la persona puede borrarla en Google Tag Manager; al repetir la instalación se agrega la correcta.`
      : `Google Tag Manager instaló la plantilla "${template.name}" ${found} y el plugin solo usa la revisión ${sha}, así que no se usó. Quedó en el workspace, sin publicar y sin ningún tag: la persona puede borrarla en Google Tag Manager, en Plantillas, y repetir la instalación.`
  );
}

/** Plantillas instaladas en el workspace (solo lectura). */
export async function listContainerTemplates(
  propertyAlias: string,
  workspaceId: string
): Promise<ContainerTemplateInfo[]> {
  const client = getGtmClient();
  const property = await getProperty(propertyAlias);
  const templates = await client.listTemplates(property, workspaceId);
  return templates.map(toContainerTemplateInfo);
}

export type EnsureTemplateInstalledResult =
  | { installed: true; alreadyExisted: true; template: ContainerTemplateInfo }
  | { installed: true; alreadyExisted: false; template: ContainerTemplateInfo };

/**
 * Detección de una plantilla de la galería. Devuelve la instalada o `null`.
 * Se usa tanto para el estado por plataforma (`gtm_get_platform_status`) como
 * para el paso previo a la instalación.
 */
export async function detectTemplate(
  propertyAlias: string,
  workspaceId: string,
  ref: GalleryTemplateRef
): Promise<ContainerTemplateInfo | null> {
  const templates = await listContainerTemplates(propertyAlias, workspaceId);
  const found = findInstalledTemplate(templates, ref);
  log.info(
    { propertyAlias, workspaceId, owner: ref.owner, repository: ref.repository, installed: found !== null },
    'detección de plantilla de la galería'
  );
  return found;
}

/**
 * Instala la plantilla si falta (idempotente) y devuelve su info.
 *
 * El consentimiento de la persona NO se verifica aquí: quien llama lo comprueba antes. Sin
 * `owner`/`repository` no se llama a la galería: nunca se adivina una plantilla.
 */
export async function installGalleryTemplate(
  propertyAlias: string,
  workspaceId: string,
  ref: GalleryTemplateRef
): Promise<EnsureTemplateInstalledResult> {
  if (!ref.owner.trim() || !ref.repository.trim()) {
    throw new AppError(
      'VALIDATION_ERROR',
      'La plantilla de la galería necesita owner y repository (nunca se adivinan).'
    );
  }

  const existing = await detectTemplate(propertyAlias, workspaceId, ref);
  if (existing) {
    assertPinnedRevision(existing, ref.sha);
    return { installed: true, alreadyExisted: true, template: existing };
  }

  const client = getGtmClient();
  const property = await getProperty(propertyAlias);
  const created = await client.importTemplateFromGallery(property, workspaceId, ref);
  const template = toContainerTemplateInfo(created);
  if (!template.templateId) {
    throw new AppError(
      'GTM_API_ERROR',
      'Google Tag Manager no confirmó que la plantilla quedó instalada. Repite la instalación: si ya está, no se duplica.'
    );
  }
  // Se pide una revisión, pero lo que cuenta es la que GTM dice que instaló.
  assertPinnedRevision(template, ref.sha, 'just-installed');

  log.info(
    {
      propertyAlias,
      workspaceId,
      owner: ref.owner,
      repository: ref.repository,
      templateId: template.templateId,
      gallerySha: template.gallerySha,
    },
    'plantilla de la galería instalada'
  );
  return { installed: true, alreadyExisted: false, template };
}
