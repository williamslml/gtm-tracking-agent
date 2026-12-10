/**
 * Cliente de Better Auth para el navegador — ver src/auth/auth.ts (server) y
 * el plan de multitenancy. Sin `baseURL`/`basePath` explícitos: usa el
 * default (mismo origen, `/api/auth`), que es exactamente lo que
 * ui/app/api/auth/[...path]/route.ts reenvía 1:1 al backend real — mismo
 * origen que el resto de la UI, así la cookie de sesión que pone Better
 * Auth queda scoped al dominio que el navegador realmente visita
 * (localhost:3011 en desarrollo), sin CORS ni SameSite=None.
 */
import { createAuthClient } from 'better-auth/react';
import { organizationClient, usernameClient } from 'better-auth/client/plugins';

export const authClient = createAuthClient({
  plugins: [organizationClient(), usernameClient()],
});
