/**
 * Nombre del producto, centralizado — ver CONVENTIONS.md, "el nombre del
 * producto nunca va hardcodeado". Cualquier texto visible (UI, emails,
 * identificadores de servidor/cliente MCP) lee de acá, nunca un literal.
 */
export const APP_NAME = process.env.APP_NAME ?? 'GTM Tracking Agent';

/**
 * Reemplazo de la URL del SDK de tracking (`window.tracker`) SOLO para desarrollo y pruebas. No hay un SDK
 * central: cada espacio lo sirve desde su propio Worker (`gtm/sdk-origin.ts` deriva la URL de la propiedad).
 * En producción esta variable se ignora. `undefined` si no está definida.
 */
export const TRACKING_SDK_URL = process.env.NODE_ENV === 'production' ? undefined : process.env.TRACKING_SDK_URL;

/**
 * URL pública del frontend (Next.js) — a diferencia de `BACKEND_URL`
 * (solo-servidor, nunca la lee un navegador, ver ENVIRONMENT.md), esta es
 * la única URL de este proyecto que necesita ser alcanzable desde
 * CUALQUIER origen: el panel de `sdk/tracking-sdk.js` corre en el sitio de
 * un cliente y necesita saber a qué dominio mandar el POST final de la
 * selección visual asistida (`createElementPick`, `browser/element-picks.ts`).
 * `undefined` si no está configurada — sin URL inventada. Solo web: en
 * escritorio la selección va al Worker del espacio (`browser/qa-space.ts`).
 */
export const APP_PUBLIC_URL = process.env.APP_PUBLIC_URL;
