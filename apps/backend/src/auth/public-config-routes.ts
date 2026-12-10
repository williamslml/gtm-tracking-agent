/**
 * Config pública, sin sesión — la pantalla de login (ui/components/
 * login-panel.tsx) necesita saber si mostrar el botón "Continuar con
 * Google" ANTES de que exista una sesión, así que no puede vivir detrás del
 * gate de `requireSession` (ver src/server.ts). Excluida explícitamente ahí
 * junto con `/api/auth/*` y `/exports/*`.
 *
 * Lee `process.env` directo en el handler (no importa el `googleLoginConfigured`
 * congelado de src/auth/auth.ts, calculado una sola vez al cargar ese
 * módulo) — evita que un test tenga que reimportar toda la app
 * (`vi.resetModules()`, que reconstruye hasta la conexión a SQLite) solo
 * para ejercitar los dos estados de esta variable.
 */
import type { FastifyInstance } from 'fastify';

export function registerPublicConfigRoutes(app: FastifyInstance): void {
  app.get('/api/config/auth-providers', async () => ({
    google: Boolean(process.env.GOOGLE_OAUTH_CLIENT_ID && process.env.GOOGLE_OAUTH_CLIENT_SECRET),
    // El wizard de onboarding (apps/frontend/components/onboarding-wizard.tsx)
    // lo usa para elegir con qué provider mandar el linkSocial al conectar
    // Google para una organización: el Client dedicado si está configurado
    // (aislamiento de scope real, ver ARCHITECTURE.md 13.7), o el de login
    // como camino heredado si no.
    googleOrgAdmin: Boolean(
      process.env.GOOGLE_ORG_ADMIN_OAUTH_CLIENT_ID && process.env.GOOGLE_ORG_ADMIN_OAUTH_CLIENT_SECRET
    ),
  }));
}
