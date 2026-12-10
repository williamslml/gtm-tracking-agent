/**
 * Parámetros de calidad por plataforma y la guía de preguntas que se genera del catálogo.
 */
import { type PlatformId, PLATFORM_CATALOG } from './catalog.js';
import { describeEventNameMode } from './naming.js';
import { PLATFORM_INPUTS } from './inputs.js';

/**
 * Parámetro de **calidad** de un evento (no es un ID de la plataforma):
 * `value`, `currency`, `transaction_id`, `contents`... Mejoran la calidad del
 * evento en esa plataforma, pero **sólo tienen sentido si el dato existe en el
 * dataLayer que estamos enviando**.
 */
export interface PlatformQualityParam {
  /** Campo del tag de la plataforma (o nombre canónico del parámetro). */
  field: string;
  /** Qué mejora del evento habilita. */
  what: string;
  /** Clave del dataLayer que lo alimenta (se busca en lo que empuja el evento). */
  dataLayerHint: string;
}

export interface PlatformQualitySpec {
  params: PlatformQualityParam[];
  /** Presente cuando la plataforma no necesita ningún parámetro extra. */
  note?: string;
}

/**
 * Parámetros de calidad por plataforma (pedido explícito del usuario,
 * 2026-09-17): "hay parámetros que si bien son importantes como currency, amount
 * etc., dependerá mucho si ese parámetro existe en el dataLayer que estamos
 * enviando; si no existe, obviamente no los pidas... recordá que no en todas
 * las plataformas es así, algunas no necesitan ni parámetros extras ni nada".
 *
 * Regla de uso: el agente **ve** el
 * dataLayer del evento (los `parameters` del EventConfig y
 * `browser_get_datalayer`), así que recomienda sólo los parámetros cuyo
 * `dataLayerHint` aparezca ahí — nunca pide un dato que el sitio no tiene.
 */
export const PLATFORM_QUALITY_PARAMS: Record<PlatformId, PlatformQualitySpec> = {
  ga4: {
    params: [
      { field: 'currency', what: 'ISO 4217; obligatorio en `purchase`/`refund` cuando hay `value`.', dataLayerHint: 'currency' },
      { field: 'value', what: 'Monto del evento (`price * quantity`).', dataLayerHint: 'value' },
      { field: 'transaction_id', what: 'ID único de la transacción; evita duplicados.', dataLayerHint: 'transaction_id' },
      { field: 'items', what: 'Items del evento (obligatorio en `purchase`).', dataLayerHint: 'items' },
      { field: 'coupon', what: 'Cupón aplicado.', dataLayerHint: 'coupon' },
    ],
  },
  google_ads: {
    params: [
      { field: 'conversionValue', what: 'Valor de la conversión (si falta, GTM manda `0`).', dataLayerHint: 'value' },
      { field: 'currency', what: 'Moneda del valor.', dataLayerHint: 'currency' },
      { field: 'orderId', what: 'Transaction ID para deduplicar.', dataLayerHint: 'transaction_id' },
    ],
  },
  floodlight: {
    params: [
      { field: 'value (Revenue)', what: 'Sólo Sales: revenue de la conversión.', dataLayerHint: 'value' },
      { field: 'orderId', what: 'Sólo Sales: ID de la orden.', dataLayerHint: 'transaction_id' },
      { field: 'quantity', what: 'Sólo Sales con conteo "items sold".', dataLayerHint: 'quantity' },
    ],
  },
  meta: {
    params: [
      { field: 'objectPropertyList: value', what: 'Valor de la conversión.', dataLayerHint: 'value' },
      { field: 'objectPropertyList: currency', what: 'Moneda del valor.', dataLayerHint: 'currency' },
      { field: 'objectPropertyList: contents / content_ids', what: 'Productos del evento (catálogos Advantage+).', dataLayerHint: 'items' },
      { field: 'objectPropertyList: num_items', what: 'Cantidad de items.', dataLayerHint: 'quantity' },
      { field: 'objectPropertyList: search_string', what: 'Término buscado.', dataLayerHint: 'search_term' },
    ],
  },
  tiktok: {
    params: [
      { field: 'contents / value / currency', what: 'Datos del evento de ecommerce.', dataLayerHint: 'value' },
      { field: 'contents[].content_id / quantity', what: 'Productos y cantidades.', dataLayerHint: 'items' },
    ],
  },
  bing: {
    params: [
      { field: 'eventValue', what: 'Valor del evento de conversión.', dataLayerHint: 'value' },
      { field: 'p_currency', what: 'Moneda del valor.', dataLayerHint: 'currency' },
    ],
  },
  clarity: {
    params: [],
    note: 'No tiene tags de evento: sólo la base con el project ID. No se le pide ningún parámetro extra.',
  },
  linkedin: {
    params: [],
    note: 'La conversión se identifica por su conversion ID y el valor se configura en Campaign Manager: no se le pasan parámetros del dataLayer.',
  },
  x_ads: {
    params: [
      { field: 'value', what: 'Valor de la conversión.', dataLayerHint: 'value' },
      { field: 'currency', what: 'Moneda ISO-4217 del valor.', dataLayerHint: 'currency' },
      { field: 'contents', what: 'Lista de productos para ecommerce (`content_id`, `num_items`, `content_price`).', dataLayerHint: 'contents' },
      { field: 'description', what: 'Descripción libre del evento.', dataLayerHint: 'description' },
      { field: 'search_string', what: 'Término buscado, para eventos de búsqueda.', dataLayerHint: 'search_string' },
    ],
    note: 'Campos declarados por la plantilla oficial "Twitter Event Pixel" (verificados contra GTM el 2026-09-19).',
  },
  custom: {
    params: [],
    note: 'Depende del script que dé el usuario: el agente lee lo que el snippet espera y sólo usa los datos que existan en el dataLayer.',
  },
};

/**
 * Guía de preguntas **por plataforma**, generada del propio catálogo.
 *
 * Pedido explícito del usuario (2026-09-17): "el chat debe saber cómo llevar
 * toda esta parte de los eventos, para que haga las preguntas respectivas
 * acorde el caso de la plataforma". Al generarla del catálogo, el prompt del
 * chat no puede quedar desincronizado: si mañana se agrega una plataforma o un
 * input, la guía cambia sola.
 */
export function buildPlatformQuestionGuide(): string {
  const lines: string[] = [];
  for (const spec of PLATFORM_CATALOG) {
    const inputs = PLATFORM_INPUTS[spec.id].filter((input) => !input.forEvents);
    const eventInputs = PLATFORM_INPUTS[spec.id].filter((input) => input.forEvents);
    const quality = PLATFORM_QUALITY_PARAMS[spec.id];
    const parts: string[] = [
      `${spec.label} (${spec.id})`,
      `base: ${spec.base?.requirement === 'none' ? 'no requiere' : spec.base?.nameHint ?? 'sin base'}`,
      `preguntar siempre: ${inputs.map((input) => input.label).join(', ') || 'nada'}`,
    ];
    if (eventInputs.length > 0) {
      parts.push(`al crear un evento: ${eventInputs.map((input) => input.label).join(', ')}`);
    }
    parts.push(`como se pone el nombre del evento en el tag: ${describeEventNameMode(spec.id)}`);
    parts.push(
      `parametros de calidad (solo si estan en el dataLayer): ${
        quality.params.map((param) => param.field).join(', ') || 'ninguno'
      }`
    );
    if (quality.note) parts.push(`nota: ${quality.note}`);
    lines.push(`  - ${parts.join(' | ')}`);
  }
  return lines.join('\n');
}
