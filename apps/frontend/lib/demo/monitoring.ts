/**
 * Rutas del sandbox para el Monitoreo GA4 (por propiedad y resumen general).
 */
import { state } from './store';
import { type DemoRequest, UNHANDLED } from './request';
import { clampDemoHours, buildDemoPropertyHealth, buildDemoOverview, demoTrendForEvent, demoMetricsForRange, demoSegmentsForEvent } from './ga4-data';

/** Monitoreo GA4 de una propiedad. */
export function handlePropertyGa4({ method, query, seg }: DemoRequest): unknown {
  if (seg[0] !== 'properties' || !seg[1]) return UNHANDLED;
  const alias = decodeURIComponent(seg[1]);

  // Monitoreo GA4 del sandbox (GAP-1 del plan) — espejos de src/ga4/routes.ts
  // sobre el estado sembrado (DEMO_GA4_PROPERTY_HEALTH + ga4Mappings), con el
  // MISMO orden de validaciones y los mismos textos de error del backend
  // real: una propiedad sin mapeo devuelve `null` (health) / `[]` (trend) /
  // error GA4_NOT_FOUND (metrics, segments), nunca echa abajo el dashboard.
  if (seg[2] === 'ga4') {
    // GET /properties/:alias/ga4/health — mismo contrato que el real: `null`
    // si la propiedad no tiene mapeo.
    if (method === 'GET' && seg[3] === 'health' && seg.length === 4) {
      return buildDemoPropertyHealth(alias);
    }
    // GET /properties/:alias/ga4/health/trend?eventName=&hours= — `eventName`
    // obligatorio; `hours` opcional (default 48, tope 168); `[]` sin mapeo.
    if (method === 'GET' && seg[3] === 'health' && seg[4] === 'trend') {
      const eventName = query.get('eventName');
      if (!eventName) throw new Error('Falta "eventName"');
      if (!state.ga4Mappings[alias]) return [];
      return demoTrendForEvent(alias, eventName, clampDemoHours(query.get('hours'), 48));
    }
    // GET /properties/:alias/ga4/metrics?startDate=&endDate= — el real valida
    // PRIMERO el mapeo y recién después las fechas; mismo orden acá.
    if (method === 'GET' && seg[3] === 'metrics') {
      if (!state.ga4Mappings[alias]) throw new Error('Mapeo GA4 no encontrado para esta propiedad');
      const startDate = query.get('startDate');
      const endDate = query.get('endDate');
      if (!startDate || !endDate) throw new Error('Faltan "startDate" y "endDate"');
      return demoMetricsForRange(alias, startDate, endDate);
    }
    // GET /properties/:alias/ga4/segments?eventName=
    if (method === 'GET' && seg[3] === 'segments') {
      const eventName = query.get('eventName');
      if (!eventName) throw new Error('Falta "eventName"');
      if (!state.ga4Mappings[alias]) throw new Error('Mapeo GA4 no encontrado para esta propiedad');
      return demoSegmentsForEvent(alias, eventName);
    }
  }
  return UNHANDLED;
}

/** Resumen de Monitoreo GA4 de todas las propiedades. */
export function handleGa4Overview({ method, pathname }: DemoRequest): unknown {
  // GET /ga4/health — resumen cross-propiedad del Monitoreo (GAP-1 del plan,
  // espejo de src/ga4/routes.ts): solo las propiedades conectadas CON mapeo
  // GA4; las que no tienen mapeo no aparecen (el dashboard las lista aparte
  // como "sin configurar" a partir de /properties).
  if (method === 'GET' && pathname === '/ga4/health') {
    return buildDemoOverview();
  }
  return UNHANDLED;
}
