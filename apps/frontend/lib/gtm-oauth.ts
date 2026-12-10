/**
 * Scopes del camino heredado (sin el Client dedicado configurado, ver
 * ARCHITECTURE.md 13.7) — mismo provider `'google'` de login, pidiendo de
 * más los scopes de GTM al vincular. Ninguno de los dos es
 * `tagmanager.publish`. `tagmanager.manage.users` es lo que permite que el
 * backend otorgue permisos Edit/Publish a las Service Accounts en nombre
 * del admin (ver src/gtm/onboarding-routes.ts) — nunca se le pide a ningún
 * otro flujo.
 */
export const GTM_ONBOARDING_SCOPES = [
  'https://www.googleapis.com/auth/tagmanager.readonly',
  'https://www.googleapis.com/auth/tagmanager.manage.users',
];

/** Provider del Client dedicado (`GOOGLE_ORG_ADMIN_OAUTH_CLIENT_ID`/`_SECRET` en el backend) para conectar la Google de una organización — ver ARCHITECTURE.md 13.7 y auth.ts. */
export const GTM_ORG_ADMIN_PROVIDER = 'gtm-org-admin';
