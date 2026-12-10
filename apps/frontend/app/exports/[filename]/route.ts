/**
 * Espejo del `GET /exports/:filename` del backend (src/catalog/routes.ts).
 * `gtm_export_catalog` devuelve `fileUrl` como `/exports/<nombre>`; al
 * servirlo bajo la misma ruta relativa acá, el botón de export del frontend no
 * necesita reescribir la URL ni conocer `BACKEND_URL` del lado del cliente.
 *
 * Reenvía la cookie de sesión al backend — gap real de auditoría de
 * seguridad: antes este proxy hacía un `fetch` server-to-server sin ninguna
 * cookie, así que aunque el backend exigiera sesión iba a fallar siempre (o,
 * como pasaba antes de ese fix, ni se pedía sesión y cualquiera con el link
 * descargaba el archivo para siempre). No se usa `proxyToBackend` (el proxy
 * de /api/backend/) porque ese lee la respuesta con `.text()` — corrompería
 * los `.xlsx` binarios; acá se necesita `.arrayBuffer()`.
 */
import { NextResponse } from 'next/server';
import { resolveBackendUrl } from '../../../lib/backend-proxy';


export async function GET(request: Request, { params }: { params: Promise<{ filename: string }> }) {
  const { filename } = await params;
  const targetUrl = new URL(`/exports/${filename}`, resolveBackendUrl());
  const cookie = request.headers.get('cookie');
  const authorization = request.headers.get('authorization');
  const response = await fetch(targetUrl, {
    headers: { ...(cookie ? { cookie } : {}), ...(authorization ? { authorization } : {}) },
  });
  const body = await response.arrayBuffer();

  return new NextResponse(body, {
    status: response.status,
    headers: {
      'content-type': response.headers.get('content-type') ?? 'application/octet-stream',
      'content-disposition': response.headers.get('content-disposition') ?? 'attachment',
    },
  });
}
