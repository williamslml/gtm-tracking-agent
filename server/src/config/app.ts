/** Nombre visible del producto. No se lee del entorno: es también el de la carpeta del agente en GTM, que tiene que ser siempre la misma. */
export const APP_NAME = 'GTM Tracking Agent';

/** Lo reemplaza el build por la versión de `plugin.json`. */
declare const __PLUGIN_VERSION__: string | undefined;
export const PLUGIN_VERSION = typeof __PLUGIN_VERSION__ === 'string' ? __PLUGIN_VERSION__ : '0.0.0-dev';
