/**
 * IDs de plataformas que los tags del contenedor ya usan, para elegirlos al
 * agregar una plataforma en vez de escribirlos. Función pura sobre los tags.
 */
import type { tagmanager_v2 } from 'googleapis';
import { galleryRefFor, PLATFORM_CATALOG, type GalleryRef } from './platform-catalog.js';

export interface PlatformSuggestion {
  platform: string;
  platformId: string;
  /** Tag donde se encontró. */
  tagName: string;
}

/** Cada patrón exige el contexto de su plataforma, para no confundir un número cualquiera con un ID. */
const PATTERNS: ReadonlyArray<[string, RegExp]> = [
  ['ga4', /\b(G-[A-Z0-9]{6,12})\b/g],
  ['google_ads', /\b(AW-\d{6,})\b/g],
  ['floodlight', /\b(DC-\d{5,})\b/g],
  ['meta', /fbq\(\s*['"]init['"]\s*,\s*['"](\d{6,20})['"]/g],
  ['tiktok', /ttq\.load\(\s*['"]([A-Z0-9]{10,})['"]/g],
  ['linkedin', /_linkedin_partner_id\s*=\s*['"]?(\d{4,})/g],
  ['x_ads', /twq\(\s*['"]config['"]\s*,\s*['"]([a-z0-9]{4,})['"]/g],
  ['clarity', /clarity\.ms\/tag\/([a-z0-9]{8,})/g],
];

/** Valores literales de un tag; las referencias a variables (`{{…}}`) no son un ID. */
function textsOf(parameters: tagmanager_v2.Schema$Parameter[] | undefined): string[] {
  return (parameters ?? []).flatMap((parameter) => [
    ...(parameter.value && !parameter.value.includes('{{')
      ? [parameter.value]
      : parameter.value
        ? [parameter.value.replace(/\{\{[^}]*\}\}/g, '')]
        : []),
    ...textsOf(parameter.list),
    ...textsOf(parameter.map),
  ]);
}

/** Campos donde las plantillas oficiales guardan el ID de la cuenta. */
const ACCOUNT_FIELD = /^(pixel_?(id|code)|partner_?id|project_?id|clarity_?(project_?)?id)$/i;

/** Los tags de conversión de Google guardan el ID de la cuenta solo con sus números. */
const NATIVE_ACCOUNT: Partial<Record<string, { platform: string; field: string; prefix: string }>> = {
  awct: { platform: 'google_ads', field: 'conversionId', prefix: 'AW-' },
  sp: { platform: 'google_ads', field: 'conversionId', prefix: 'AW-' },
  flc: { platform: 'floodlight', field: 'advertiserId', prefix: 'DC-' },
  fls: { platform: 'floodlight', field: 'advertiserId', prefix: 'DC-' },
};

/** Plataforma de un tag `cvt_…`, por la plantilla de la galería que usa. */
export function platformOfTemplate(
  type: string,
  templates: readonly tagmanager_v2.Schema$CustomTemplate[]
): string | null {
  const reference = templates.find(
    (item) =>
      type === `cvt_${item.galleryReference?.galleryTemplateId}` ||
      (item.templateId && type.endsWith(`_${item.templateId}`))
  )?.galleryReference;
  const isSame = (other: GalleryRef | undefined) =>
    other !== undefined &&
    other.owner.toLowerCase() === reference?.owner?.toLowerCase() &&
    other.repository.toLowerCase() === reference?.repository?.toLowerCase();
  return (
    PLATFORM_CATALOG.find((spec) => isSame(galleryRefFor(spec, 'base')) || isSame(galleryRefFor(spec, 'event')))?.id ??
    null
  );
}

/** ID que un tag nativo de Bing o de una plantilla guarda en su propio campo. */
export function accountField(
  tag: tagmanager_v2.Schema$Tag,
  templates: readonly tagmanager_v2.Schema$CustomTemplate[]
): [string, string] | null {
  const native = NATIVE_ACCOUNT[tag.type ?? ''];
  if (native) {
    const id = tag.parameter?.find((item) => item.key === native.field)?.value?.trim() ?? '';
    return /^\d+$/.test(id) ? [native.platform, `${native.prefix}${id}`] : null;
  }
  const platform =
    tag.type === 'baut' ? 'bing' : tag.type?.startsWith('cvt_') ? platformOfTemplate(tag.type, templates) : null;
  if (!platform) return null;
  const id = tag.parameter
    ?.find((item) => (platform === 'bing' ? item.key === 'tagId' : ACCOUNT_FIELD.test(item.key ?? '')))
    ?.value?.trim();
  return id && !id.includes('{{') ? [platform, id] : null;
}

export function suggestPlatforms(
  tags: readonly tagmanager_v2.Schema$Tag[],
  templates: readonly tagmanager_v2.Schema$CustomTemplate[] = []
): PlatformSuggestion[] {
  const found = new Map<string, PlatformSuggestion>();
  const add = (platform: string, platformId: string, tag: tagmanager_v2.Schema$Tag) => {
    const key = `${platform}:${platformId}`;
    if (!found.has(key)) found.set(key, { platform, platformId, tagName: tag.name ?? 'Tag sin nombre' });
  };
  for (const tag of tags) {
    const account = accountField(tag, templates);
    if (account) add(...account, tag);
    const text = textsOf(tag.parameter).join('\n');
    for (const [platform, pattern] of PATTERNS) {
      for (const match of text.matchAll(pattern)) {
        add(platform, match[1]!, tag);
      }
    }
  }
  return [...found.values()];
}
