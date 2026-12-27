/**
 * Providers de detección por red, en orden de lista (ver tracking/types.ts).
 *
 * Para agregar una plataforma: un archivo con su `TrackingProvider` y una línea
 * acá. El registry hace el resto (pre-filtro por host, puntaje, resolución de
 * ambigüedad), así que no hay que tocar nada más.
 */
import type { TrackingProvider } from '../types.js';
import { floodlightProvider, ga4Provider, googleAdsProvider } from './google.js';
import { linkedinProvider, xAdsProvider } from './linkedin-x.js';
import { metaPixelProvider } from './meta.js';
import { bingUetProvider, clarityProvider } from './microsoft.js';
import { tiktokProvider } from './tiktok.js';

export const TRACKING_PROVIDERS: readonly TrackingProvider[] = [
  // Orden = prioridad ante un empate exacto de confianza y especificidad: primero
  // los hits con más estructura propia (JSON, path con parámetros) y después los
  // genéricos.
  tiktokProvider,
  metaPixelProvider,
  linkedinProvider,
  xAdsProvider,
  bingUetProvider,
  floodlightProvider,
  googleAdsProvider,
  ga4Provider,
  clarityProvider,
];

export {
  bingUetProvider,
  clarityProvider,
  floodlightProvider,
  ga4Provider,
  googleAdsProvider,
  linkedinProvider,
  metaPixelProvider,
  tiktokProvider,
  xAdsProvider,
};
