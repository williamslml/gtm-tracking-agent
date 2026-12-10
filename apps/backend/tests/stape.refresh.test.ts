import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StoredOAuthProvider } from '../src/stape/oauth-provider.js';
import { createRefresher, needsRefresh } from '../src/stape/refresh.js';
import { readRecord, updateRecord } from '../src/stape/store.js';

const USER = 'user-1';
const tokens = (n: number) => ({ access_token: `acceso-${n}`, refresh_token: `renovacion-${n}`, token_type: 'Bearer', expires_in: 3600 });
let directory: string;

beforeEach(async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), 'gtm-agent-renovar-'));
  process.env.GTM_AGENT_DATA_DIR = directory;
});
afterEach(async () => {
  delete process.env.GTM_AGENT_DATA_DIR;
  await rm(directory, { recursive: true, force: true });
});

const expired = () =>
  updateRecord(USER, (record) => {
    record.gtm = { tokens: tokens(1), obtainedAt: Date.now() - 3600_000 };
  });
const provider = () => new StoredOAuthProvider(USER, 'gtm', 'http://127.0.0.1:1/cb');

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
    await Promise.all([app(USER, 'gtm'), app(USER, 'gtm'), mcp(USER, 'gtm'), mcp(USER, 'gtm')]);
    expect(renew).toHaveBeenCalledTimes(1);
    expect((await readRecord(USER)).gtm?.tokens?.access_token).toBe('acceso-2');
  });

  it('un intento con la llave vieja no borra el acceso que otro ya renovó', async () => {
    await expired();
    const late = provider();
    await late.tokens();
    await provider().saveTokens(tokens(2));
    await late.invalidateCredentials('tokens');
    expect((await readRecord(USER)).gtm?.tokens?.access_token).toBe('acceso-2');

    // Sin renovación de por medio, el rechazo sí borra el acceso.
    const current = provider();
    await current.tokens();
    await current.invalidateCredentials('tokens');
    expect((await readRecord(USER)).gtm?.tokens).toBeUndefined();
  });
});
