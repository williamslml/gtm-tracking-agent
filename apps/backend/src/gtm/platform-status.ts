/**
 * Estado por plataforma de destino (ver ARCHITECTURE.md 12.8): responde "¿está
 * instalada esta plataforma en esta propiedad?" sin tocar nada — es lo que usa
 * el panel de detalles de la propiedad (mismo espíritu que
 * `getTrackingSdkStatus` para el SDK) y el propio agente antes de crear tags.
 *
 * Detección en 3 niveles, siempre re-verificada contra GTM (la base sólo
 * guarda trazas, nunca decide):
 *   1. consentimiento registrado (`platform_consents`);
 *   2. plantilla oficial de la galería instalada (por owner/repository);
 *   3. etiqueta base creada en el workspace y publicada en la versión live.
 */
import { getGtmClientForCredential, getProperty } from './client.js';
import type { ResolvedGtmCredential } from './credentials.js';
import {
  PLATFORM_CATALOG,
  baseHasOwnGalleryTemplate,
  galleryRefFor,
  galleryTemplateTagType,
  platformNeedsGalleryTemplate,
  type PlatformId,
  type PlatformSpec,
} from './platform-catalog.js';
import { detectTemplate } from './template-install.js';
import { getPlatformConsents } from './platform-consents.js';
import type { ContainerScope } from './container-roles.js';
import { stripAgentPrefix, withAgentPrefix } from './attribution.js';

export type PlatformState =
  /** Falta el consentimiento humano (sólo plataformas de terceros). */
  | 'no-consent'
  /** Hay consentimiento pero la plantilla oficial de la galería no está instalada. */
  | 'template-missing'
  /** No hay base creada. */
  | 'not-installed'
  /** La base existe en el workspace pero no está publicada. */
  | 'installed-not-published'
  /** La base está publicada: la plataforma está activa en el sitio. */
  | 'installed';

export interface PlatformStatus {
  platform: PlatformId;
  label: string;
  state: PlatformState;
  needsConsent: boolean;
  consent: { granted: boolean; revoked: boolean; platformId: string | null };
  /** Conexión vigente ("Partners"): con alias e id, para mostrarla y seleccionarla en el chat. */
  connection: { id: string; alias: string | null; platformId: string | null } | null;
  /**
   * Todas las conexiones vigentes de la plataforma, con su alcance (`null`:
   * todo el alcance del contenedor). Un sitio puede tener varios destinos de
   * la misma plataforma, cada uno para una parte del sitio.
   */
  connections: Array<{ id: string; alias: string | null; platformId: string | null; scope: ContainerScope | null }>;
  template: { needed: boolean; detectable: boolean; installed: boolean; templateId: string | null; gallerySha: string | null };
  base: { nameHint: string; tagId: string | null; inLive: boolean } | null;
}

/** Prefijo del ID por tipo (así se reconoce la base aunque la renombren a mano). */
const ID_PREFIX: Record<string, string> = {
  measurement: 'G-',
  ads: 'AW-',
  floodlight: 'DC-',
};

function detectBaseTag(
  spec: PlatformSpec,
  tags: Array<{ tagId?: string | null; name?: string | null; type?: string | null; parameter?: Array<{ key?: string | null; value?: string | null }> | null }>,
  /**
   * Type real de la plantilla de la base (sólo cuando la base tiene su PROPIA
   * plantilla de galería, ej. TikTok). Permite reconocerla aunque la renombren.
   */
  galleryBaseType?: string | null
): { tagId: string; } | null {
  const base = spec.base;
  if (!base) return null;
  const expectedName = withAgentPrefix(base.nameHint);
  const prefix = base.idKind ? ID_PREFIX[base.idKind] : undefined;

  for (const tag of tags) {
    // Tolera el prefijo legado `[Agent] ` en el nombre (ver attribution.ts).
    if (stripAgentPrefix(tag.name ?? '') === expectedName) return { tagId: tag.tagId ?? '' };
    if (!prefix) continue;
    const idValue =
      tag.parameter?.find((parameter) => parameter.key === 'tagId' || parameter.key === 'conversionId')?.value ?? '';
    if (tag.type === base.tagType && idValue.startsWith(prefix)) return { tagId: tag.tagId ?? '' };
  }

  // Base de galería con plantilla propia (hoy sólo TikTok): el type la
  // identifica sin ambigüedad porque los tags de EVENTO de esa plataforma usan
  // OTRA plantilla (la oficial), así que su type es distinto. Sin esto, la base
  // desaparecía del panel apenas alguien la renombraba a mano.
  if (galleryBaseType) {
    const byType = tags.find((tag) => tag.type === galleryBaseType);
    if (byType) return { tagId: byType.tagId ?? '' };
  }
  return null;
}

export async function getPlatformsStatus(
  propertyAlias: string,
  workspaceId: string,
  credential?: ResolvedGtmCredential
): Promise<PlatformStatus[]> {
  const client = getGtmClientForCredential(credential);
  const property = await getProperty(propertyAlias);
  const [tags, liveVersion, consents] = await Promise.all([
    client.listTags(property, workspaceId),
    client.getLiveVersion(property).catch(() => null),
    getPlatformConsents(propertyAlias),
  ]);
  const liveTagIds = new Set((liveVersion?.tag ?? []).map((tag) => tag.tagId ?? ''));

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
    // usar plantillas distintas (TikTok: base de luratic, eventos la oficial).
    // El consentimiento es el gate de seguridad, no la fuente de coordenadas.
    const eventRef = galleryRefFor(spec, 'event');
    const baseRef = galleryRefFor(spec, 'base');
    const baseOwnTemplate = baseHasOwnGalleryTemplate(spec);
    // Un solo `galleryTemplateId` guardado por conexión: sólo se usa como pista
    // cuando la plataforma tiene una plantilla para todo (si no, apuntaría a la
    // del otro rol — ver el comentario en gtm/gallery-tag-type.ts).
    const singleTemplate = !baseOwnTemplate;
    const storedGalleryTemplateId = singleTemplate ? (consent?.galleryTemplateId ?? null) : null;

    // Solo se mira la galería de plataformas que podrían estar instaladas: sin
    // consentimiento (cuando hace falta) el estado ya es `no-consent` y no tiene
    // sentido pagar llamadas extra a GTM para reportarlo.
    const shouldDetectTemplate = templateNeeded && (!needsConsent || granted);
    const eventTemplate =
      shouldDetectTemplate && eventRef
        ? await detectTemplate(
            propertyAlias,
            workspaceId,
            { ...eventRef, galleryTemplateId: storedGalleryTemplateId },
            credential
          )
        : null;
    const baseTemplate =
      shouldDetectTemplate && baseOwnTemplate && baseRef
        ? await detectTemplate(propertyAlias, workspaceId, baseRef, credential)
        : eventTemplate;
    // Todas las plantillas que la plataforma necesita tienen que estar.
    const templatesInstalled = shouldDetectTemplate && eventTemplate !== null && (!baseOwnTemplate || baseTemplate !== null);

    // La base de galería con plantilla propia se reconoce por su type
    // (`cvt_<galleryTemplateId>`), no sólo por el nombre.
    const galleryBaseType =
      baseOwnTemplate && baseTemplate?.galleryTemplateId
        ? galleryTemplateTagType(baseTemplate.galleryTemplateId)
        : null;

    const baseTag = detectBaseTag(spec, tags, galleryBaseType);
    const inLive = baseTag ? liveTagIds.has(baseTag.tagId) : false;

    let state: PlatformState;
    if (needsConsent && !granted) state = 'no-consent';
    else if (templateNeeded && !templatesInstalled) state = 'template-missing';
    else if (!baseTag) state = 'not-installed';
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
      base: spec.base ? { nameHint: withAgentPrefix(spec.base.nameHint), tagId: baseTag?.tagId ?? null, inLive } : null,
    });
  }
  return statuses;
}
