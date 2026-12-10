/**
 * Plantillas oficiales de GTM (galería) para los destinos que no son nativos
 * de Google — Meta, TikTok, Bing/UET, Clarity, etc. Ver `ARCHITECTURE.md 12.8`.
 *
 * Dos reglas que este módulo hace cumplir:
 *
 * 1. **Nunca escribimos plantillas propias**: sólo se instalan y se usan las
 *    oficiales de la galería (`workspaces.templates.import_from_gallery`).
 *    El tag resultante lleva el `type` que define la plantilla, nunca un
 *    `cvt_` nuestro.
 * 2. **Detección antes de instalar**: se busca por `galleryReference.owner` +
 *    `galleryReference.repository` (no por nombre — tolera que alguien la
 *    renombre a mano), y el `sha` que devuelve GTM se registra para
 *    trazabilidad. Idempotente: si ya está, no se toca la galería.
 */
import { getGtmClientForCredential, getProperty } from './client.js';
import type { ResolvedGtmCredential } from './credentials.js';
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
  } | null;
}): ContainerTemplateInfo {
  return {
    templateId: template.templateId ?? '',
    name: template.name ?? '',
    galleryOwner: template.galleryReference?.owner ?? null,
    galleryRepository: template.galleryReference?.repository ?? null,
    gallerySha: template.galleryReference?.version ?? null,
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

/** Plantillas instaladas en el workspace (solo lectura). */
export async function listContainerTemplates(
  propertyAlias: string,
  workspaceId: string,
  credential?: ResolvedGtmCredential
): Promise<ContainerTemplateInfo[]> {
  const client = getGtmClientForCredential(credential);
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
  ref: GalleryTemplateRef,
  credential?: ResolvedGtmCredential
): Promise<ContainerTemplateInfo | null> {
  const templates = await listContainerTemplates(propertyAlias, workspaceId, credential);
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
 * El consentimiento humano NO se verifica acá: este módulo no conoce las
 * propiedades ni la base — quien llama (la tool `gtm_ensure_template_installed`)
 * debe verificar el consentimiento registrado ANTES de invocarlo. Aun así el
 * chequeo de la referencia es cerrado a propósito: sin `owner`/`repository`
 * no se llama a la galería (nunca se adivina una plantilla).
 */
export async function installGalleryTemplate(
  propertyAlias: string,
  workspaceId: string,
  ref: GalleryTemplateRef,
  credential?: ResolvedGtmCredential
): Promise<EnsureTemplateInstalledResult> {
  if (!ref.owner.trim() || !ref.repository.trim()) {
    throw new AppError(
      'VALIDATION_ERROR',
      'La plantilla de la galería necesita owner y repository (nunca se adivinan).'
    );
  }

  const existing = await detectTemplate(propertyAlias, workspaceId, ref, credential);
  if (existing) {
    return { installed: true, alreadyExisted: true, template: existing };
  }

  const client = getGtmClientForCredential(credential);
  const property = await getProperty(propertyAlias);
  const created = await client.importTemplateFromGallery(property, workspaceId, ref);
  const template = toContainerTemplateInfo(created);
  if (!template.templateId) {
    throw new AppError('GTM_API_ERROR', 'GTM no devolvió templateId al instalar la plantilla de la galería');
  }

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
