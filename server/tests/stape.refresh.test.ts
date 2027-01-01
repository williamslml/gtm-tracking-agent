import { describe, expect, it, vi } from 'vitest';
import { createGateway } from '../src/stape/gateway.js';
import { StoredOAuthProvider } from '../src/stape/oauth-provider.js';
import { createRefresher, needsRefresh } from '../src/stape/refresh.js';
import { readRecord, updateRecord } from '../src/stape/store.js';

const tokens = (n: number) => ({
  access_token: `acceso-${n}`,
  refresh_token: `renovacion-${n}`,
  token_type: 'Bearer',
  expires_in: 3600,
});

const expired = () =>
  updateRecord((record) => {
    record.gtm = { tokens: tokens(1), obtainedAt: Date.now() - 3600_000 };
  });
const provider = () => new StoredOAuthProvider('gtm', 'http://127.0.0.1:1/cb');

describe('renovación del acceso', () => {
  it('solo renueva cuando está por vencer', () => {
    const now = 10_000_000;
    expect(needsRefresh({ tokens: tokens(1), obtainedAt: now }, now)).toBe(false);
    expect(needsRefresh({ tokens: tokens(1), obtainedAt: now - 3500_000 }, now)).toBe(true);
    expect(needsRefresh({ tokens: tokens(1) }, now)).toBe(false);
  });

  it('muchas consultas a la vez, incluso desde dos procesos, renuevan una sola vez', async () => {
    await expired();
    const renew = vi.fn(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
      await provider().saveTokens(tokens(2));
    });
    const app = createRefresher(renew);
    const mcp = createRefresher(renew);
    await Promise.all([app('gtm'), app('gtm'), mcp('gtm'), mcp('gtm')]);
    expect(renew).toHaveBeenCalledTimes(1);
    expect((await readRecord()).gtm?.tokens?.access_token).toBe('acceso-2');
  });

  it('si se desconecta mientras renueva, el acceso no vuelve', async () => {
    await expired();
    const renewing = provider();
    await renewing.tokens();
    await updateRecord((record) => void delete record.gtm);
    await renewing.saveTokens(tokens(2));
    expect((await readRecord()).gtm?.tokens).toBeUndefined();
  });

  it.each([
    ['un corte pasajero no obliga a conectar otra vez', 503, { retryable: true }, false],
    ['si Google rechaza la llave, pide conectar otra vez', 400, { code: 'GTM_PERMISSION_DENIED' }, true],
  ])('%s', async (_name, status, expected, needsReconnect) => {
    await updateRecord((record) => {
      record.gtm = {
        tokens: tokens(1),
        obtainedAt: Date.now(),
        clientInformation: { client_id: 'cliente', redirect_uris: ['http://127.0.0.1:1/cb'] },
      };
    });
    vi.stubGlobal('fetch', async (input: string | URL, init?: RequestInit) => {
      const path = new URL(String(input)).pathname;
      if (path.includes('.well-known')) return new Response('', { status: 404 });
      if (path.endsWith('/token'))
        return Response.json({ error: status === 400 ? 'invalid_grant' : 'temporarily_unavailable' }, { status });
      return new Response('', { status: init?.method === 'POST' ? 401 : 405 });
    });
    try {
      await expect(createGateway()('agent', 'gtm', 'gtm_tag_read', { action: 'list' })).rejects.toMatchObject(expected);
    } finally {
      vi.unstubAllGlobals();
    }
    expect((await readRecord()).gtm?.needsReconnect ?? false).toBe(needsReconnect);
  });

  it('un intento con la llave vieja no borra el acceso que otro ya renovó', async () => {
    await expired();
    const late = provider();
    await late.tokens();
    await provider().saveTokens(tokens(2));
    await late.invalidateCredentials('tokens');
    expect((await readRecord()).gtm?.tokens?.access_token).toBe('acceso-2');

    // Sin renovación de por medio, el rechazo sí borra el acceso.
    const current = provider();
    await current.tokens();
    await current.invalidateCredentials('tokens');
    expect((await readRecord()).gtm?.tokens).toBeUndefined();
  });
});
