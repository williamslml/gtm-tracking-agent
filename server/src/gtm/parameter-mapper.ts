/**
 * Traduce el parámetro que devuelve la API de GTM (`{key, value, type}`, donde `type` es la codificación
 * propia de GTM: 'template'|'boolean'|'integer'|'list'|'map'|'trigger_reference'|'tag_reference') a
 * `CatalogParameter`: `{name, source, type, description?}`.
 *
 * Un tag de evento de GA4 no manda sus parámetros ("Event Parameters", "User Properties") como parámetros
 * planos: los manda como `type: 'list'` de filas `type: 'map'`, cada una con dos entradas,
 * `{key: 'name', value: '<nombre>'}` y `{key: 'value', value: '<variable o literal>'}` (o `parameter` y `parameterValue`). Esas filas se
 * expanden en un parámetro cada una.
 *
 * Límites:
 * - No resuelve el tipo real de una variable `template`: GTM no lo sabe, así que figura como 'string'.
 * - Un `list` o `map` sin forma de tabla nombre/valor queda como 'array' u 'object', sin desglosar.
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

/** La tabla de ajustes de un evento de GA4 llama a sus columnas `parameter` y `parameterValue`; las demás, `name` y `value`. */
export const rowName = (row: tagmanager_v2.Schema$Parameter) =>
  row.map?.find((entry) => entry.key === 'name' || entry.key === 'parameter')?.value;

/**
 * Una fila de tabla nombre/valor tiene la forma `{type: 'map', map: [{key: 'name', value: '...'}, {key: 'value', value: '...'}]}`
 * — la convención real de GTM para "Event Parameters"/"User Properties" (GA4),
 * "Custom Parameters" (Google Ads), etc. `null` si esta fila puntual no la respeta
 * (map sin key 'name', por ejemplo) — se descarta esa fila, no toda la tabla.
 */
function mapNameValueRow(row: tagmanager_v2.Schema$Parameter): CatalogParameter | null {
  if (row.type !== 'map' || !row.map) return null;
  const name = rowName(row);
  const valueEntry = row.map.find((entry) => entry.key === 'value' || entry.key === 'parameterValue');
  if (!name) return null;

  return { name, source: resolveValueSource(valueEntry?.value), type: 'string' };
}

/** `true` solo si TODAS las filas de la lista respetan la convención nombre/valor — una lista mixta o de otro uso no se fuerza. */
function isNameValueTable(param: tagmanager_v2.Schema$Parameter): boolean {
  if (param.type !== 'list' || !param.list || param.list.length === 0) return false;
  return param.list.every(
    (row) => row.type === 'map' && row.map?.some((entry) => entry.key === 'name' || entry.key === 'parameter')
  );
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
