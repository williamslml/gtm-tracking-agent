/**
 * Equivalente de src/config/app.ts para el bundle de cliente — Next.js solo
 * expone al navegador las env vars con prefijo NEXT_PUBLIC_ (ver
 * CONVENTIONS.md, regla de APP_NAME).
 */
export const APP_NAME = process.env.NEXT_PUBLIC_APP_NAME ?? 'GTM Tracking Agent';
