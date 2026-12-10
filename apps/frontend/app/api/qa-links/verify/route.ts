/**
 * Ruta pública, SIN sesión — la llama `tracker-qa.js` corriendo en el sitio de
 * un CLIENTE, antes de registrar nada, para validar la firma del link de QA
 * manual (ver `browser/qa-links.ts`). Mismo criterio exacto que
 * `app/api/element-picks/[id]/route.ts`: el backend Fastify es "solo-servidor"
 * (nunca expuesto directo a internet, ver `BACKEND_URL` en ENVIRONMENT.md),
 * así que esta es la única puerta pública hacia `POST /api/qa-links/verify` —
 * reenvía server-to-server SIN cookie a propósito y con CORS abierto (el
 * origen es el dominio del cliente, nunca el propio frontend).
 *
 * No hay identidad del lado del sitio ajeno: lo único que devuelve es si la
 * firma es válida, y esa firma solo la puede haber generado el backend con
 * `QA_LINK_SECRET` (que nunca sale del servidor).
 */
import { NextResponse, type NextRequest } from 'next/server';
import { resolveBackendUrl } from '../../../../lib/backend-proxy';


const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  // Private Network Access (Chrome): una página pública que llama a una
  // dirección de loopback/red privada (el caso de la app corriendo en
  // `http://localhost:3011` mientras el SDK corre en el sitio https de un
  // cliente) necesita este ok explícito, tanto en el preflight como en la
  // respuesta real. Sin esto el navegador corta el fetch con
  // "Permission was denied for this request to access the `loopback` address space".
  'Access-Control-Allow-Private-Network': 'true',
};

/** Preflight — los navegadores lo mandan antes de un POST cross-origin con JSON. */
export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: CORS_HEADERS });
}

export async function POST(request: NextRequest) {
  const targetUrl = new URL('/api/qa-links/verify', resolveBackendUrl());
  const bodyText = await request.text();

  // IP real de quien está parado en el sitio del cliente, nunca la de este
  // servidor de Next.js — para que el rate limit del backend
  // (checkRateLimit, browser/qa-link-routes.ts) tenga sentido.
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
