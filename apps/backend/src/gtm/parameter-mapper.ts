/**
 * Mapea el parámetro CRUDO que devuelve la API de GTM (`tag.parameter`,
 * forma `{key, value, type}` — `type` acá es la codificación propia de GTM:
 * 'template'|'boolean'|'integer'|'list'|'map'|'trigger_reference'|'tag_reference',
 * nada que ver con nuestro `type` de negocio) a la forma que espera el
 * frontend (`CatalogParameter`, `apps/frontend/lib/types.ts`): `{name, source, type, description?}`.
 *
 * Gap real cerrado: antes de esto, `published_events_catalog.parameters` se
 * guardaba con la forma cruda de GTM tal cual (`reconcile.ts`), así que con
 * datos reales `parameter.name` era `undefined` — el frontend asume esta
 * forma en todos lados (catalog-event-detail.tsx, parametersSummary) pero
 * nunca hubo un mapeo real, solo coincidía en los fixtures de test/demo.
 *
 * Segundo gap real cerrado (encontrado en auditoría): un tag de evento de
 * GA4 real NO manda sus parámetros ("Event Parameters"/"User Properties")
 * como parámetros planos — los manda como `type: 'list'` de filas
 * `type: 'map'`, cada una con dos entradas `{key: 'name', value: '<nombre>'}`
 * / `{key: 'value', value: '<variable o literal>'}` (confirmado contra
 * `Schema$Parameter` real de `googleapis`: "key... Ignored for list values",
 * "list... this list parameter's parameters", "map... must have keys").
 * Sin este caso, CADA tag de GA4 real perdía sus parámetros de evento por
 * completo (una sola fila inútil en vez de currency/value/item_id/etc.) —
 * exactamente el caso de uso que esta función existe para resolver.
 *
 * Límite real que sigue documentado a propósito (no fingir precisión):
 * - No resuelve el tipo runtime real de una variable `template` (GTM no lo
 *   sabe en config — `{{DLV - value}}` puede terminar siendo un number en
 *   el dataLayer real, acá se guarda como 'string').
 * - `list`/`map` que NO tengan la forma de tabla nombre/valor (poco común,
 *   variantes de tags que no son de este proyecto) quedan como 'array'/'object'
 *   sin desglosar — mismo criterio que antes, pero ya no es el caso común.
 */
import type { tagmanager_v2 } from 'googleapis';

export interface CatalogParameter {
  name: string;
  source: string;
  type: string;
  description?: string;
}

const VARIABLE_REFERENCE_PATTERN = /^\{\{(.+)\}\}$/;

function businessTypeFor(gtmType: string | null | undefined): string {
  switch (gtmType) {
    case 'boolean':
      return 'boolean';
    case 'integer':
      return 'number';
    case 'list':
      return 'array';
    case 'map':
      return 'object';
    default:
      return 'string';
  }
}

function resolveValueSource(value: string | null | undefined): string {
  const variableRef = value?.match(VARIABLE_REFERENCE_PATTERN)?.[1];
  return variableRef ?? value ?? '';
}

/**
 * Una fila de tabla nombre/valor tiene la forma `{type: 'map', map: [{key: 'name', value: '...'}, {key: 'value', value: '...'}]}`
 * — la convención real de GTM para "Event Parameters"/"User Properties" (GA4),
 * "Custom Parameters" (Google Ads), etc. `null` si esta fila puntual no la respeta
 * (map sin key 'name', por ejemplo) — se descarta esa fila, no toda la tabla.
 */
function mapNameValueRow(row: tagmanager_v2.Schema$Parameter): CatalogParameter | null {
  if (row.type !== 'map' || !row.map) return null;
  const nameEntry = row.map.find((entry) => entry.key === 'name');
  const valueEntry = row.map.find((entry) => entry.key === 'value');
  if (!nameEntry?.value) return null;

  return { name: nameEntry.value, source: resolveValueSource(valueEntry?.value), type: 'string' };
}

/** `true` solo si TODAS las filas de la lista respetan la convención nombre/valor — una lista mixta o de otro uso no se fuerza. */
function isNameValueTable(param: tagmanager_v2.Schema$Parameter): boolean {
  if (param.type !== 'list' || !param.list || param.list.length === 0) return false;
  return param.list.every((row) => row.type === 'map' && row.map?.some((entry) => entry.key === 'name'));
}

/** `null` para parámetros que no son datos del evento en sí — referencias internas de GTM a otro trigger/tag, o una tabla nombre/valor (se expande aparte, ver `mapGtmParameters`). */
export function mapGtmParameterToCatalogParameter(param: tagmanager_v2.Schema$Parameter): CatalogParameter | null {
  if (param.type === 'trigger_reference' || param.type === 'tag_reference') return null;
  if (isNameValueTable(param)) return null;
  if (!param.key) return null;

  return {
    name: param.key,
    source: resolveValueSource(param.value),
    type: businessTypeFor(param.type),
  };
}

export function mapGtmParameters(parameters: tagmanager_v2.Schema$Parameter[] | undefined): CatalogParameter[] {
  const result: CatalogParameter[] = [];
  for (const param of parameters ?? []) {
    if (isNameValueTable(param)) {
      for (const row of param.list ?? []) {
        const mapped = mapNameValueRow(row);
        if (mapped) result.push(mapped);
      }
      continue;
    }
    const mapped = mapGtmParameterToCatalogParameter(param);
    if (mapped) result.push(mapped);
  }
  return result;
}
