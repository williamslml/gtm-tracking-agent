/**
 * De dónde salen las rutas de una propiedad además de sus enlaces: los triggers y variables
 * publicados, las páginas de GA4 y las notas del cliente. Todo es dato: solo se toman rutas.
 */
import type { tagmanager_v2 } from 'googleapis';
import { readLiveVersion } from '../catalog/published.js';
import { ga4LinkOf, runFullReport } from '../ga4/report.js';
import type { GtmPropertyRecord } from '../gtm/gtm-client.js';
import { readTextIfExists } from '../store/atomic-file.js';
import { clientNotePath } from '../store/notes.js';

export interface SourceRoutes {
  /** Rutas o direcciones completas, sin filtrar: el inventario aplica el alcance. */
  paths: string[];
  notReviewed: string[];
}

const PAGE_VARIABLE = /\{\{\s*(page (path|url)|url|.*\b(path|ruta|url)\b.*)\s*\}\}/i;
const isRoute = (value: unknown): value is string =>
  typeof value === 'string' && /^(https?:\/\/|\/)[^\s{}()*|^$\\]*$/.test(value);

/** Las rutas que nombran las condiciones y las tablas de búsqueda sobre la dirección de la página. */
export function routesInVersion(version: tagmanager_v2.Schema$ContainerVersion): string[] {
  const found: string[] = [];
  for (const trigger of version.trigger ?? []) {
    for (const condition of [
      ...(trigger.filter ?? []),
      ...(trigger.customEventFilter ?? []),
      ...(trigger.autoEventFilter ?? []),
    ]) {
      const value = (key: string) => condition.parameter?.find((item) => item.key === key)?.value;
      const target = value('arg1');
      if (PAGE_VARIABLE.test(value('arg0') ?? '') && condition.type !== 'matchRegex' && isRoute(target))
        found.push(target);
    }
  }
  for (const variable of version.variable ?? []) {
    if (!PAGE_VARIABLE.test(variable.parameter?.find((item) => item.key === 'input')?.value ?? '')) continue;
    for (const row of variable.parameter?.find((item) => item.key === 'map')?.list ?? []) {
      const key = row.map?.find((item) => item.key === 'key')?.value;
      if (isRoute(key)) found.push(key);
    }
  }
  return found;
}

async function ga4Pages(property: GtmPropertyRecord): Promise<string[]> {
  const link = ga4LinkOf(property);
  if (!link) return [];
  const { rows } = await runFullReport(
    {
      propertyId: link.ga4PropertyId,
      dateRanges: [{ startDate: '28daysAgo', endDate: 'yesterday' }],
      dimensions: ['hostName', 'pagePath'],
      metrics: ['screenPageViews'],
    },
    2_000
  );
  return rows
    .sort((a, b) => (b.metrics[0] ?? 0) - (a.metrics[0] ?? 0))
    .flatMap(({ dimensions: [host = '', path = ''] }) =>
      host.includes('.') && path.startsWith('/') ? [`https://${host}${path}`] : []
    );
}

function noteRoutes(property: GtmPropertyRecord): string[] {
  return (['catalog', 'map'] as const).flatMap((note) => {
    const text = readTextIfExists(clientNotePath(property.client, note)) ?? '';
    return [...text.matchAll(/https?:\/\/[^\s|)<>"'`]+|(?<=[\s«"'`])\/[a-z0-9][\w\-/.]*(?=[\s»"'`|,])/gi)].map(
      (match) => match[0]
    );
  });
}

export async function readSourceRoutes(property: GtmPropertyRecord): Promise<SourceRoutes> {
  const result: SourceRoutes = { paths: [], notReviewed: [] };
  const sources: Array<[string, () => Promise<string[]> | string[]]> = [
    ['los triggers y variables de GTM', async () => routesInVersion((await readLiveVersion(property.alias)) ?? {})],
    ['las páginas de GA4', () => ga4Pages(property)],
    ['las notas del cliente', () => noteRoutes(property)],
  ];
  for (const [name, read] of sources) {
    try {
      result.paths.push(...(await read()));
    } catch {
      result.notReviewed.push(`No se pudieron leer ${name}.`);
    }
  }
  return result;
}
