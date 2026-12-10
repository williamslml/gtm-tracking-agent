/**
 * Plataformas de destino del formulario del chat (ver ARCHITECTURE.md 12.8).
 *
 * Elegir una plataforma acá **es el consentimiento humano** que habilita al
 * agente a instalar la plantilla oficial de la galería y crear sus tags: el
 * formulario lo registra server-side (`POST /api/properties/:alias/platform-consents`,
 * que exige rol `editor`+) y el backend falla cerrado sin ese registro. El
 * agente nunca puede darse el consentimiento a sí mismo.
 *
 * La lista refleja el catálogo del backend (`gtm/platform-catalog.ts`) — es lo
 * único que se puede elegir; cualquier otra plataforma va por Custom HTML con
 * el snippet oficial (opción "Otra").
 */

export interface DestinationPlatform {
  id: string;
  label: string;
  /** Cómo se llama el ID que hay que pedirle al usuario para esa plataforma. */
  idLabel: string;
  /** Ejemplo de ID (placeholder) — nunca un ID real inventado. */
  idHint: string;
}

export const DESTINATION_PLATFORMS: DestinationPlatform[] = [
  { id: 'ga4', label: 'GA4', idLabel: 'Measurement ID', idHint: 'G-XXXXXXXXXX' },
  { id: 'google_ads', label: 'Google Ads', idLabel: 'ID de conversión', idHint: 'AW-XXXXXXXXX' },
  { id: 'floodlight', label: 'Floodlight', idLabel: 'ID de anunciante', idHint: 'DC-XXXXXXXX' },
  { id: 'meta', label: 'Meta', idLabel: 'Pixel ID', idHint: '123456789012345' },
  { id: 'tiktok', label: 'TikTok', idLabel: 'Pixel ID', idHint: 'CXXXXXXXXXXXXXXXXXXX' },
  { id: 'bing', label: 'Bing', idLabel: 'UET Tag ID', idHint: '123456789' },
  { id: 'clarity', label: 'Clarity', idLabel: 'Project ID', idHint: 'abcdefghij' },
  { id: 'linkedin', label: 'LinkedIn', idLabel: 'Partner ID', idHint: '1234567' },
  { id: 'x_ads', label: 'X/Twitter Ads', idLabel: 'Pixel ID', idHint: 'o1a2b3c4d5' },
  // "Otra": el agente pide por chat el nombre de la plataforma y su script
  // (snippet oficial) y arma un tag de Custom HTML — acá sólo se elige.
  { id: 'custom', label: 'Otros', idLabel: 'Nombre de la plataforma', idHint: 'Ej: Pinterest' },
];

export function destinationLabelFor(platformId: string): string {
  return DESTINATION_PLATFORMS.find((platform) => platform.id === platformId)?.label ?? platformId;
}

/**
 * Plataformas que se pueden configurar desde el detalle de la propiedad
 * (Plataformas). **"Otra" (Custom HTML) queda afuera a propósito** (pedido del
 * usuario, 2026-09-17): esa opción sólo existe en el chat, porque necesita que
 * el agente le pida al usuario el nombre y el script del vendor.
 */
export const CONFIGURABLE_PLATFORMS = DESTINATION_PLATFORMS.filter((platform) => platform.id !== 'custom');

/** Una conexión ya configurada en Partners (con alias) — se elige sin volver a cargar el ID. */
export interface DestinationConnection {
  id: string;
  platform: string;
  platformId: string | null;
  alias: string | null;
}

/** Cómo se muestra una conexión: su alias, o plataforma + ID si todavía no tiene alias. */
export function connectionLabel(connection: DestinationConnection): string {
  const alias = connection.alias?.trim();
  if (alias) return alias;
  const platform = DESTINATION_PLATFORMS.find((item) => item.id === connection.platform);
  const label = platform?.label ?? connection.platform;
  return connection.platformId ? `${label} (${connection.platformId})` : label;
}

/**
 * Línea que se agrega al mensaje del chat para que el modelo sepa a dónde
 * enviar: las **conexiones ya configuradas** (por alias, sin ID: el agente las
 * resuelve contra `platform-consents`) y, si el usuario lo marcó, **Otros**.
 *
 * Desde 2026-09-18 el formulario del chat ya no permite dar de alta
 * plataformas nuevas (eso vive en el detalle de la propiedad → Plataformas):
 * acá solo se eligen las conexiones existentes más "Otros", que el agente
 * resuelve pidiéndole al usuario el nombre y el script.
 */
export function composeDestinationsLine(
  connections: DestinationConnection[] = [],
  options: { other?: boolean } = {}
): string {
  const parts = connections.map((connection) => connectionLabel(connection));
  if (options.other) parts.push('Otros (otra plataforma)');
  return parts.length > 0 ? `Enviar a: ${parts.join(', ')}.` : '';
}
