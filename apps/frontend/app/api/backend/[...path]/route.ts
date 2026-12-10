/**
 * Proxy server-side de las rutas de negocio hacia el backend Fastify
 * (src/server.ts): `/api/backend/<resto>` en el navegador →
 * `${BACKEND_URL}/api/<resto>` en el backend. Better Auth tiene su propio
 * proxy separado (ver ../auth/[...path]/route.ts) porque ese no reescribe
 * el path — ver el comentario en src/auth/auth.ts sobre por qué.
 */
import { type NextRequest } from 'next/server';
import { proxyToBackend } from '../../../../lib/backend-proxy';

type RouteContext = { params: Promise<{ path: string[] }> };

async function forward(request: NextRequest, { params }: RouteContext) {
  const { path } = await params;
  return proxyToBackend(request, `/api/${path.join('/')}`);
}

export const GET = forward;
export const POST = forward;
export const PUT = forward;
export const PATCH = forward;
export const DELETE = forward;
