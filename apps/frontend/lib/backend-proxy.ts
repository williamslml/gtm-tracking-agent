/**
 * Lógica compartida entre los dos proxies server-side hacia el backend
 * Fastify (src/server.ts): app/api/backend/[...path]/route.ts (rutas de
 * negocio, reescribe `/api/backend/<resto>` → `/api/<resto>`) y
 * app/api/auth/[...path]/route.ts (Better Auth, reenvía `/api/auth/<resto>`
 * 1:1 — ver src/auth/auth.ts sobre por qué el path no se reescribe acá).
 *
 * La cookie de sesión se reenvía tal cual llega del navegador, y el
 * `set-cookie`/`location` de la respuesta del backend se reenvían de vuelta
 * — así la cookie de Better Auth queda scoped al origen que el navegador
 * realmente visita, y una redirección (ej. magic-link/verify) la resuelve
 * el navegador, no este proxy (`redirect: 'manual'` en el fetch interno).
 */
import { NextResponse, type NextRequest } from 'next/server';

/** URL del backend, compartida por todas las rutas del servidor que le reenvían pedidos. */
export function resolveBackendUrl(): string {
  const url = process.env.BACKEND_URL;
  if (!url) throw new Error('BACKEND_URL no está configurada. Revisa apps/frontend/.env.example.');
  return url;
}

/**
 * El path llega del navegador (`/api/backend/<resto>`): un segmento `..` haría
 * que `new URL(...)` normalice y escape del prefijo `/api/`, alcanzando rutas
 * internas del backend con la cookie de sesión puesta. Se valida segmento por
 * segmento antes de construir la URL destino.
 */
function hasUnsafeSegments(backendPath: string): boolean {
  return backendPath.split('/').some((segment) => segment === '..' || segment === '.');
}

/** Estados que no admiten cuerpo: pasar incluso un texto vacío hace fallar la respuesta. */
const NULL_BODY_STATUS = new Set([204, 205, 304]);

export async function proxyToBackend(request: NextRequest, backendPath: string): Promise<NextResponse> {
  if (hasUnsafeSegments(backendPath)) {
    return NextResponse.json({ error: 'VALIDATION_ERROR', message: 'Ruta inválida' }, { status: 400 });
  }

  const targetUrl = new URL(backendPath, resolveBackendUrl());
  targetUrl.search = request.nextUrl.search;

  // Métodos que pueden llevar body. PATCH FALTABA (bug real 2026-09-18: el
  // guardado de una conexión en Plataformas —PATCH .../platform-consents/:id—
  // llegaba al proxy sin body, así que el backend lo rechazaba por inválido y
  // la UI solo mostraba un error genérico).
  const BODY_METHODS = new Set(['POST', 'PUT', 'PATCH']);
  const canHaveBody = BODY_METHODS.has(request.method);
  const bodyText = canHaveBody ? await request.text() : '';
  const cookie = request.headers.get('cookie');
  // Better Auth valida origin/referer contra trustedOrigins (protección
  // CSRF, ver node_modules/better-auth/dist/api/middlewares/origin-check) —
  // sin reenviarlos, cualquier POST a /api/auth/* (login incluido) vuelve
  // 403 aunque venga del navegador real.
  const origin = request.headers.get('origin');
  const referer = request.headers.get('referer');
  // Identidad de la app de escritorio (token local y organización elegida).
  const authorization = request.headers.get('authorization');
  const organization = request.headers.get('x-gtm-agent-organization');

  const response = await fetch(targetUrl, {
    method: request.method,
    headers: {
      ...(cookie ? { cookie } : {}),
      ...(authorization ? { authorization } : {}),
      ...(organization ? { 'x-gtm-agent-organization': organization } : {}),
      ...(origin ? { origin } : {}),
      ...(referer ? { referer } : {}),
      ...(bodyText ? { 'content-type': request.headers.get('content-type') ?? 'application/json' } : {}),
    },
    body: bodyText || undefined,
    redirect: 'manual',
    // Si la persona detiene la respuesta, el backend también se entera.
    signal: request.signal,
  });

  const headers = new Headers({ 'content-type': response.headers.get('content-type') ?? 'application/json' });
  for (const setCookie of response.headers.getSetCookie()) {
    headers.append('set-cookie', setCookie);
  }
  const location = response.headers.get('location');
  if (location) headers.set('location', location);
  // El cuerpo se pasa a medida que llega (el chat responde por partes); `no-transform`
  // evita que la compresión lo retenga.
  if (headers.get('content-type')?.startsWith('text/event-stream')) headers.set('cache-control', 'no-cache, no-transform');

  return new NextResponse(NULL_BODY_STATUS.has(response.status) ? null : response.body, { status: response.status, headers });
}
