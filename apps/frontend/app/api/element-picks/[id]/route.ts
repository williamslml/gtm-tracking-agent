/**
 * Ruta pública, SIN sesión — la llama el panel de `sdk/tracking-sdk.js`,
 * corriendo en el sitio de un CLIENTE (selección visual asistida, ver
 * ARCHITECTURE.md, junto a QA manual). El backend Fastify es "solo-servidor"
 * (nunca expuesto directo a internet, ver `BACKEND_URL` en ENVIRONMENT.md) —
 * esta es la única puerta pública hacia `POST /api/element-picks/:id`,
 * reenviando server-to-server SIN cookie a propósito (el token de un solo
 * uso en la URL es la única autorización, mismo criterio que un link de
 * recuperación de contraseña) y con CORS abierto (el origen es el dominio
 * del cliente, nunca el propio frontend — a diferencia de
 * `../backend/[...path]/route.ts`, que sí reenvía la cookie de sesión para
 * llamadas same-origin autenticadas).
 */
import { NextResponse, type NextRequest } from 'next/server';
import { resolveBackendUrl } from '../../../../lib/backend-proxy';


const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  // Private Network Access (Chrome): el panel del SDK corre en el sitio https
  // de un cliente y le pega a la app — si la app está en una dirección de
  // loopback/red privada (el caso de desarrollo local en
  // `http://localhost:3011`), el navegador exige este ok explícito tanto en el
  // preflight como en la respuesta real, o corta el request con "Permission was
  // denied for this request to access the `loopback` address space".
  'Access-Control-Allow-Private-Network': 'true',
};

/** Preflight — los navegadores lo mandan antes de un POST cross-origin con JSON. */
export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: CORS_HEADERS });
}

type RouteContext = { params: Promise<{ id: string }> };

export async function POST(request: NextRequest, { params }: RouteContext) {
  const { id } = await params;
  const targetUrl = new URL(`/api/element-picks/${id}`, resolveBackendUrl());
  const bodyText = await request.text();

  // IP real de quien está parado en el sitio del cliente, nunca la de este
  // servidor de Next.js — para que el rate limit del backend
  // (checkRateLimit, browser/element-pick-routes.ts) tenga sentido. Best
  // effort: depende de que la plataforma de hosting complete este header,
  // mismo límite ya documentado en lib/rate-limit.ts.
  const forwardedFor = request.headers.get('x-forwarded-for');

  const response = await fetch(targetUrl, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(forwardedFor ? { 'x-forwarded-for': forwardedFor } : {}),
    },
    body: bodyText,
  });

  const responseBody = await response.text();
  return new NextResponse(responseBody, {
    status: response.status,
    headers: { 'content-type': 'application/json', ...CORS_HEADERS },
  });
}
