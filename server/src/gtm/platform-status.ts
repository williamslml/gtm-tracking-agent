/**
 * Estado por plataforma de destino: responde "¿está instalada esta plataforma en esta propiedad?" sin
 * tocar nada.
 *
 * Detección en 3 niveles, siempre comprobada contra GTM (lo guardado solo es una pista):
 *   1. consentimiento registrado;
 *   2. plantilla de la galería instalada (por owner/repository);
 *   3. tag base creado en el workspace y publicado en la versión live.
 */
import { accountField } from './platform-suggestions.js';
import { firesOnPageLoad, isBaseTag } from './tagging-style-qa.js';
import { getGtmClient, getProperty } from './client.js';
import {
  PLATFORM_CATALOG,
  baseHasOwnGalleryTemplate,
  galleryRefFor,
  galleryTemplateTagType,
  platformNeedsGalleryTemplate,
  type PlatformId,
  type PlatformSpec,
} from './platform-catalog.js';
import { childLogger } from '../lib/logger.js';
import { findInstalledTemplate, toContainerTemplateInfo } from './template-install.js';
import { getPlatformConsents } from './platform-consents.js';
import type { ContainerScope } from './container-roles.js';
import { stripAgentPrefix } from './attribution.js';

const log = childLogger('gtm.platform-status');

export type PlatformState =
  /** Falta el consentimiento humano (solo plataformas de terceros). */
  | 'no-consent'
  /** Hay consentimiento pero la plantilla oficial de la galería no está instalada. */
  | 'template-missing'
  /** No hay base creada. */
  | 'not-installed'
  /** La base existe, pero está en pausa: no funciona hasta reactivarla. */
  | 'paused'
  /** La base existe en el workspace pero no está publicada. */
  | 'installed-not-published'
  /** La base existe en el workspace, pero no se pudo leer lo publicado: no se sabe si está activa. */
  | 'publication-unknown'
  /** La base está publicada: la plataforma está activa en el sitio. */
  | 'installed';

export interface PlatformStatus {
  platform: PlatformId;
  label: string;
  state: PlatformState;
  needsConsent: boolean;
  consent: { granted: boolean; revoked: boolean; platformId: string | null };
  /** Conexión vigente, con alias e id para mostrarla y elegirla. */
  connection: { id: string; alias: string | null; platformId: string | null } | null;
  /**
   * Todas las conexiones vigentes de la plataforma, con su alcance (`null`:
   * todo el alcance del contenedor). Un sitio puede tener varios destinos de
   * la misma plataforma, cada uno para una parte del sitio.
   */
  connections: Array<{ id: string; alias: string | null; platformId: string | null; scope: ContainerScope | null }>;
  template: {
    needed: boolean;
    detectable: boolean;
    installed: boolean;
    templateId: string | null;
    gallerySha: string | null;
  };
  /** `inLive` es null si no se pudo leer lo publicado. */
  base: { nameHint: string; tagId: string | null; inLive: boolean | null } | null;
}

/** Prefijo del ID por tipo (así se reconoce la base aunque la renombren a mano). */
const ID_PREFIX: Record<string, string> = {
  measurement: 'G-',
  ads: 'AW-',
  floodlight: 'DC-',
};

function detectBaseTag(
  spec: PlatformSpec,
  tags: Array<{
    tagId?: string | null;
    name?: string | null;
    type?: string | null;
    parameter?: Array<{ key?: string | null; value?: string | null }> | null;
  }>,
  /**
   * Type real de la plantilla de la base (solo cuando la base tiene su PROPIA
   * plantilla de galería, ej. TikTok). Permite reconocerla aunque la renombren.
   */
  galleryBaseType?: string | null
): { tagId: string } | null {
  const base = spec.base;
  if (!base) return null;
  const expectedName = base.nameHint;
  const prefix = base.idKind ? ID_PREFIX[base.idKind] : undefined;

  for (const tag of tags) {
    // Tolera el prefijo `[Agent] ` en el nombre (ver attribution.ts).
    if (stripAgentPrefix(tag.name ?? '') === expectedName) return { tagId: tag.tagId ?? '' };
    if (!prefix) continue;
    const idValue =
      tag.parameter?.find((parameter) => parameter.key === 'tagId' || parameter.key === 'conversionId')?.value ?? '';
    if (tag.type === base.tagType && idValue.startsWith(prefix)) return { tagId: tag.tagId ?? '' };
  }

  // Base de galería con plantilla propia (hoy solo TikTok): el type la identifica sin ambigüedad, aunque
  // alguien la renombre a mano, porque los tags de EVENTO de esa plataforma usan OTRA plantilla.
  if (galleryBaseType) {
    const byType = tags.find((tag) => tag.type === galleryBaseType);
    if (byType) return { tagId: byType.tagId ?? '' };
  }
  return null;
}

export async function getPlatformsStatus(propertyAlias: string, workspaceId: string): Promise<PlatformStatus[]> {
  const client = getGtmClient();
  const property = await getProperty(propertyAlias);
  const [listed, triggers, templates, live, consents] = await Promise.all([
    client.listTags(property, workspaceId),
    client.listTriggers(property, workspaceId),
    client.listTemplates(property, workspaceId),
    client.getLiveVersion(property).then(
      (version) => ({ tags: version?.tag ?? [] }),
      (error: unknown) => {
        log.warn({ err: error, propertyAlias }, 'no se pudo leer lo publicado para el estado de las plataformas');
        return null;
      }
    ),
    getPlatformConsents(propertyAlias),
  ]);
  // Con dos bases, decide la activa: pedir que se reactive la otra duplicaría las vistas.
  const tags = [...listed].sort((a, b) => Number(a.paused === true) - Number(b.paused === true));
  const liveTagIds = live && new Set(live.tags.filter((tag) => tag.paused !== true).map((tag) => tag.tagId ?? ''));
  const installedTemplates = templates.map(toContainerTemplateInfo);

  const statuses: PlatformStatus[] = [];
  for (const spec of PLATFORM_CATALOG) {
    // Puede haber varias conexiones por plataforma: manda la que sigue activa.
    const consent =
      consents.find((item) => item.platform === spec.id && item.revokedAt === null) ??
      consents.find((item) => item.platform === spec.id) ??
      null;
    const granted = consent !== null && consent.revokedAt === null;
    const needsConsent = spec.base?.kind === 'gallery' || spec.base?.kind === 'custom-html';

    const templateNeeded = platformNeedsGalleryTemplate(spec);
    // Las coordenadas salen del CATÁLOGO por rol: la base y los eventos pueden
    // usar plantillas distintas (X y TikTok).
    // El consentimiento es el gate de seguridad, no la fuente de coordenadas.
    const eventRef = galleryRefFor(spec, 'event');
    const baseRef = galleryRefFor(spec, 'base');
    const baseOwnTemplate = baseHasOwnGalleryTemplate(spec);
    // Un solo `galleryTemplateId` guardado por conexión: solo se usa como pista
    // cuando la plataforma tiene una plantilla para todo (si no, apuntaría a la
    // del otro rol — ver el comentario en gtm/gallery-tag-type.ts).
    const singleTemplate = !baseOwnTemplate;
    const storedGalleryTemplateId = singleTemplate ? (consent?.galleryTemplateId ?? null) : null;

    // Sin consentimiento (cuando hace falta) el estado ya es `no-consent`: la plantilla no cambia nada.
    const shouldDetectTemplate = templateNeeded && (!needsConsent || granted);
    const eventTemplate =
      shouldDetectTemplate && eventRef
        ? findInstalledTemplate(installedTemplates, { ...eventRef, galleryTemplateId: storedGalleryTemplateId })
        : null;
    const baseTemplate =
      shouldDetectTemplate && baseOwnTemplate && baseRef
        ? findInstalledTemplate(installedTemplates, baseRef)
        : eventTemplate;
    // Todas las plantillas que la plataforma necesita tienen que estar.
    const templatesInstalled =
      shouldDetectTemplate && eventTemplate !== null && (!baseOwnTemplate || baseTemplate !== null);

    // La base de galería con plantilla propia se reconoce por su type
    // (`cvt_<galleryTemplateId>`), no solo por el nombre.
    const galleryBaseType =
      baseOwnTemplate && baseTemplate?.galleryTemplateId
        ? galleryTemplateTagType(baseTemplate.galleryTemplateId)
        : null;

    const baseTag =
      detectBaseTag(spec, tags, galleryBaseType) ??
      // Con otro nombre sigue siendo la base: sin esto se propondría duplicarla.
      tags
        .filter(
          (tag) =>
            isBaseTag(tag, { onPageLoad: firesOnPageLoad(tag, triggers), isKnown: true }) &&
            accountField(tag, templates)?.[0] === spec.id
        )
        .map((tag) => ({ tagId: tag.tagId ?? '' }))[0] ??
      null;
    const inLive = baseTag ? (liveTagIds?.has(baseTag.tagId) ?? null) : false;

    let state: PlatformState;
    if (needsConsent && !granted) state = 'no-consent';
    else if (templateNeeded && !templatesInstalled) state = 'template-missing';
    else if (!baseTag) state = 'not-installed';
    else if (tags.find((tag) => tag.tagId === baseTag.tagId)?.paused === true) state = 'paused';
    else if (inLive === null) state = 'publication-unknown';
    else state = inLive ? 'installed' : 'installed-not-published';

    statuses.push({
      platform: spec.id,
      label: spec.label,
      state,
      needsConsent,
      consent: { granted, revoked: consent?.revokedAt != null, platformId: consent?.platformId ?? null },
      connection: granted && consent ? { id: consent.id, alias: consent.alias, platformId: consent.platformId } : null,
      connections: consents
        .filter((item) => item.platform === spec.id && item.revokedAt === null)
        .map((item) => ({ id: item.id, alias: item.alias, platformId: item.platformId, scope: item.scope })),
      template: {
        needed: templateNeeded,
        detectable: Boolean(eventRef),
        installed: templatesInstalled,
        templateId: (baseOwnTemplate ? baseTemplate : eventTemplate)?.templateId ?? null,
        gallerySha: (baseOwnTemplate ? baseTemplate : eventTemplate)?.gallerySha ?? null,
      },
      base: spec.base ? { nameHint: spec.base.nameHint, tagId: baseTag?.tagId ?? null, inLive } : null,
    });
  }
  return statuses;
}
