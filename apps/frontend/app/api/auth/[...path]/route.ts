/**
 * Proxy server-side de Better Auth hacia el backend Fastify (src/server.ts):
 * `/api/auth/<resto>` en el navegador → `${BACKEND_URL}/api/auth/<resto>`
 * en el backend — el path NO se reescribe (a diferencia de
 * ../backend/[...path]/route.ts), porque `basePath` de Better Auth
 * (src/auth/auth.ts) queda en su default `/api/auth` y esa es la ruta real
 * que src/auth/routes.ts monta sobre Fastify. El navegador llega acá tanto
 * por fetch del SPA (ui/lib/auth-client.ts) como por navegación directa —
 * el link del magic link en el email apunta a esta misma ruta.
 */
import { type NextRequest } from 'next/server';
import { proxyToBackend } from '../../../../lib/backend-proxy';

type RouteContext = { params: Promise<{ path: string[] }> };

async function forward(request: NextRequest, { params }: RouteContext) {
  const { path } = await params;
  return proxyToBackend(request, `/api/auth/${path.join('/')}`);
}

export const GET = forward;
export const POST = forward;
