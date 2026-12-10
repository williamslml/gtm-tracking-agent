/**
 * Rutas del sandbox para el catálogo de eventos publicados.
 */
import { state } from './store';
import { type DemoRequest, UNHANDLED } from './request';

/** Catálogo de eventos publicados. */
export function handleCatalog({ method, pathname, query, body, seg }: DemoRequest): unknown {
  // GET /catalog?propertyAlias=&status=&sinceDate=&untilDate=&search=&containerVersionId=&missingDescription=
  if (method === 'GET' && pathname === '/catalog') {
    const propertyAlias = query.get('propertyAlias');
    const status = query.get('status');
    const search = query.get('search')?.toLowerCase();
    const containerVersionId = query.get('containerVersionId');
    const missingDescription = query.get('missingDescription') === 'true';
    const sinceDate = query.get('sinceDate');
    const untilDate = query.get('untilDate');
    return state.catalogRows.filter((row) => {
      if (propertyAlias && row.propertyAlias !== propertyAlias) return false;
      if (status && row.status !== status) return false;
      if (search && !row.eventName.toLowerCase().includes(search) && !row.tagName.toLowerCase().includes(search))
        return false;
      if (containerVersionId && row.containerVersionId !== containerVersionId) return false;
      if (missingDescription && !row.parameters.some((parameter) => !parameter.description)) return false;
      // Mismo filtro de fecha inclusivo que src/catalog/routes.ts (DateRangeFilter).
      if (sinceDate) {
        const published = Date.parse(row.publishedAt);
        if (!Number.isNaN(published) && published < Date.parse(sinceDate)) return false;
      }
      if (untilDate) {
        const published = Date.parse(row.publishedAt);
        if (!Number.isNaN(published) && published > Date.parse(untilDate)) return false;
      }
      return true;
    });
  }

  // PUT /properties/:alias/catalog/:id/parameters/:name — único carve-out a "solo lectura" (nunca borra, mismo criterio que la ruta real).
  if (
    method === 'PUT' &&
    seg[0] === 'properties' &&
    seg[1] &&
    seg[2] === 'catalog' &&
    seg[3] &&
    seg[4] === 'parameters' &&
    seg[5]
  ) {
    const rowId = seg[3];
    const parameterName = decodeURIComponent(seg[5]);
    const description = typeof body?.description === 'string' ? body.description.trim() : '';
    if (!description) throw new Error('La descripción no puede quedar vacía');

    const row = state.catalogRows.find(
      (candidate) => candidate.id === rowId && candidate.propertyAlias === decodeURIComponent(seg[1])
    );
    if (!row) throw new Error(`Fila de catálogo "${rowId}" no encontrada`);
    const parameter = row.parameters.find((candidate) => candidate.name === parameterName);
    if (!parameter) throw new Error(`Parámetro "${parameterName}" no encontrado en esta fila del catálogo`);

    parameter.description = description;
    return row;
  }
  return UNHANDLED;
}
