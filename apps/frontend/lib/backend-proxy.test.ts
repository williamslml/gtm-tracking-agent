import { NextRequest } from 'next/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { proxyToBackend } from './backend-proxy';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('proxyToBackend', () => {
  it('entrega cada parte de la respuesta sin esperar el final', async () => {
    vi.stubEnv('BACKEND_URL', 'http://127.0.0.1:4000');
    let finish = () => {};
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('data: primero\n\n'));
        finish = () => controller.close();
      },
    });
    vi.stubGlobal('fetch', vi.fn(async () => new Response(stream, { headers: { 'content-type': 'text/event-stream' } })));
    const response = await proxyToBackend(new NextRequest('http://127.0.0.1:3011/api/backend/x'), '/api/x');
    const { value } = await response.body!.getReader().read();
    expect(new TextDecoder().decode(value)).toBe('data: primero\n\n');
    expect(response.headers.get('cache-control')).toContain('no-transform');
    finish();
  });

  it('reenvía una respuesta sin contenido sin convertirla en error', async () => {
    vi.stubEnv('BACKEND_URL', 'http://127.0.0.1:4000');
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 204 })));
    const response = await proxyToBackend(
      new NextRequest('http://127.0.0.1:3011/api/backend/google/connection?server=gtm', { method: 'DELETE' }),
      '/api/google/connection'
    );
    expect(response.status).toBe(204);
    expect(await response.text()).toBe('');
  });
});
