/**
 * Datos que hay que pedirle a la persona para cada plataforma (IDs y etiquetas de conversión).
 */
import { type PlatformId } from './catalog.js';

/** Datos que hay que pedirle al humano para armar el tag de cada plataforma. */
export type PlatformInputKey =
  | 'measurementId'
  | 'conversionId'
  | 'conversionLabel'
  | 'advertiserId'
  | 'activityGroupTag'
  | 'activityTag'
  | 'pixelId'
  | 'tagId'
  | 'partnerId'
  | 'linkedinConversionId'
  | 'projectId'
  /** "Otra plataforma": el nombre lo da el usuario por chat (ej. "Pinterest"). */
  | 'scriptName'
  // Campos reales del tag nativo `baut` (Bing/UET), vistos en producción.
  | 'uetqName'
  | 'customEventAction';

export interface PlatformInput {
  key: PlatformInputKey;
  label: string;
  /** Ejemplo de formato (placeholder) — nunca un ID real inventado. */
  hint: string;
  /** ¿Sin esto no se puede crear el tag? */
  required: boolean;
  /**
   * ¿El dato sólo hace falta para los **tags de evento**, no para la base?
   * Ej.: el conversion label de Ads o el activity tag de Floodlight pertenecen a
   * una acción de conversión puntual; la base se crea sólo con el ID de cuenta.
   * Marca esto para pedirlo recién cuando se arma un evento y no bloquear la base.
   */
  forEvents?: boolean;
}

/**
 * Inputs por plataforma (pedido explícito del usuario, 2026-09-17: "en algunos
 * casos especiales se necesita el conversion label id, pídelo, también creo en
 * Floodlight"). El agente **pide** lo que falte — nunca lo inventa: son datos
 * que sólo la cuenta del cliente tiene (el label de una conversión de Ads, el
 * activity group/tag de Floodlight, el conversion id de LinkedIn).
 *
 * `forEvents` marca lo que es de una conversión puntual y no de la base.
 */
export const PLATFORM_INPUTS: Record<PlatformId, PlatformInput[]> = {
  ga4: [{ key: 'measurementId', label: 'Measurement ID', hint: 'G-XXXXXXXXXX', required: true }],
  google_ads: [
    { key: 'conversionId', label: 'ID de conversión', hint: 'AW-XXXXXXXXX', required: true },
    // El tag de conversión (awct) necesita también el LABEL de esa conversión
    // puntual: es único por acción de conversión, no por cuenta.
    {
      key: 'conversionLabel',
      label: 'Conversion label',
      hint: 'AbCdEfGhIj-KLmNoPqRs',
      required: true,
      forEvents: true,
    },
  ],
  floodlight: [
    { key: 'advertiserId', label: 'Advertiser ID', hint: '1234567', required: true },
    { key: 'activityGroupTag', label: 'Activity group tag', hint: 'Ej: AGHK-123-456', required: true, forEvents: true },
    { key: 'activityTag', label: 'Activity tag', hint: 'Ej: ATHK-123-456', required: true, forEvents: true },
  ],
  meta: [{ key: 'pixelId', label: 'Pixel ID', hint: '123456789012345', required: true }],
  tiktok: [{ key: 'pixelId', label: 'Pixel ID', hint: 'CXXXXXXXXXXXXXXXXXXX', required: true }],
  bing: [
    // La clave del Tag ID en el tag nativo `baut` es **`tagId`**, NO `uetTagId`:
    // GTM descarta en silencio las claves que no existen en el tag (verificado
    // contra GTM el 2026-09-19 — con `uetTagId` el tag quedaba sin Tag ID y no
    // emitía ningún hit; con `tagId` sale `bat.bing.com/action/0?ti=<id>`).
    { key: 'tagId', label: 'UET Tag ID', hint: '123456789', required: true },
    // Campos reales del tag nativo `baut` (vistos en tags de producción,
    // 2026-09-17). `uetqName` es un campo del tag pero NO un dato de la cuenta:
    // en el export real siempre es `uetq`, así que no se exige (el backend lo
    // completa con `uetq` si no viene). `customEventAction` sí es obligatorio
    // para un evento `CUSTOM`: el export real lo trae en todos ellos.
    { key: 'uetqName', label: 'Nombre de la cola de UET', hint: 'uetq (el estándar)', required: false },
    { key: 'customEventAction', label: 'Event action (eventos custom)', hint: 'Ej: RegistroExitoso', required: true, forEvents: true },
  ],
  // Clarity es solo la base: un único ID y ningún evento.
  clarity: [{ key: 'projectId', label: 'Project ID', hint: 'abcdefghij', required: true }],
  linkedin: [
    { key: 'partnerId', label: 'Partner ID', hint: '1234567', required: true },
    // Las conversiones de LinkedIn se identifican por su propio id, que genera
    // Campaign Manager — no por un nombre de evento.
    { key: 'linkedinConversionId', label: 'ID de conversión', hint: '12345678', required: true, forEvents: true },
  ],
  // "Otra plataforma": no hay IDs fijos — el agente pide por chat el NOMBRE de
  // la plataforma y su SCRIPT (snippet oficial) y arma un tag de Custom HTML.
  // X/Twitter Ads: la base se configura con el Pixel ID (`pixel_id` en la
  // plantilla oficial) y cada evento lleva el evento de conversión que genera
  // Ads Manager (`conversion_id`), más los datos de la conversión.
  x_ads: [
    { key: 'pixelId', label: 'Pixel ID', hint: 'Ej: o1a2b3c4d5', required: true },
    {
      key: 'conversionId',
      label: 'ID de evento de conversión',
      hint: 'Ej: tw-o1a2b3c4d5-6e7f8g',
      required: true,
      forEvents: true,
    },
  ],
  custom: [{ key: 'scriptName', label: 'Nombre de la plataforma', hint: 'Ej: Pinterest', required: true }],
};
