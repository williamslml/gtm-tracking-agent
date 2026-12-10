/**
 * IDs de plataformas que las etiquetas del contenedor ya usan, para elegirlos al
 * agregar una plataforma en vez de escribirlos. Función pura sobre las etiquetas.
 */
import type { tagmanager_v2 } from 'googleapis';

export interface PlatformSuggestion {
  platform: string;
  platformId: string;
  /** Etiqueta donde se encontró. */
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

/** Valores literales de una etiqueta; las referencias a variables (`{{…}}`) no son un ID. */
function textsOf(parameters: tagmanager_v2.Schema$Parameter[] | undefined): string[] {
  return (parameters ?? []).flatMap((parameter) => [
    ...(parameter.value && !parameter.value.includes('{{') ? [parameter.value] : parameter.value ? [parameter.value.replace(/\{\{[^}]*\}\}/g, '')] : []),
    ...textsOf(parameter.list),
    ...textsOf(parameter.map),
  ]);
}

export function suggestPlatforms(tags: readonly tagmanager_v2.Schema$Tag[]): PlatformSuggestion[] {
  const found = new Map<string, PlatformSuggestion>();
  for (const tag of tags) {
    const text = textsOf(tag.parameter).join('\n');
    for (const [platform, pattern] of PATTERNS) {
      for (const match of text.matchAll(pattern)) {
        const platformId = match[1]!;
        found.set(`${platform}:${platformId}`, found.get(`${platform}:${platformId}`) ?? { platform, platformId, tagName: tag.name ?? 'Etiqueta sin nombre' });
      }
    }
  }
  return [...found.values()];
}
