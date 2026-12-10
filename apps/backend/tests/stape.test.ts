import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { anyGoogleAccountAllowed, canSend, emailFromAccessToken } from '../src/stape/account.js';
import { createConnections, type Authorize } from '../src/stape/connection.js';
import { createGateway, type StapeCall, type Transport } from '../src/stape/gateway.js';
import { assertAllowed } from '../src/stape/policy.js';
import { readRecord, updateRecord } from '../src/stape/store.js';
import { createSync } from '../src/stape/sync.js';

const USER = 'user-1';
const EMAIL = 'persona@example.com';
const TOKENS = { access_token: 'secreto-de-acceso', token_type: 'Bearer' };
let directory: string;

beforeEach(async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), 'gtm-agent-stape-'));
  process.env.GTM_AGENT_DATA_DIR = directory;
  vi.stubEnv('GTM_AGENT_GOOGLE_ANY_ACCOUNT', '');
});
afterEach(async () => {
  vi.unstubAllEnvs();
  delete process.env.GTM_AGENT_DATA_DIR;
  await rm(directory, { recursive: true, force: true });
});

const connect = (...servers: Array<'gtm' | 'ga4'>) =>
  updateRecord(USER, (record) => {
    for (const server of servers) record[server] = { tokens: TOKENS };
  });

describe('lista permitida', () => {
  const forbidden: Array<[string, Record<string, unknown>]> = [
    ['gtm_version', { action: 'publish' }],
    ['gtm_version', { action: 'setLatest' }],
    ['gtm_version', { action: 'update' }],
    ['gtm_workspace', { action: 'bulkUpdate' }],
    ['gtm_workspace', { action: 'remove' }],
    ['gtm_container', { action: 'remove' }],
    ['gtm_container', { action: 'combine' }],
    ['gtm_container', { action: 'moveTagId' }],
    ['gtm_account', { action: 'update' }],
    ['gtm_user_permission', { action: 'create' }],
    ['gtm_user_permission', { action: 'list' }],
    ['gtm_environment', { action: 'reauthorize' }],
    ['gtm_template', { action: 'create' }],
    ['gtm_client', { action: 'create' }],
    ['gtm_built_in_variable', { action: 'remove' }],
    ['gtm_built_in_variable', { action: 'revert' }],
    ['gtm_tag', {}],
    ['gtm_auth_status', { action: 'publish' }],
    ['constructor', { action: 'list' }],
  ];

  it.each(forbidden)('el modelo no puede usar %s %o', (tool, args) => {
    expect(() => assertAllowed('agent', 'gtm', tool, args)).toThrow(/no se permite/i);
  });

  it('el estilo nativo puede habilitar variables integradas, solo por el camino del agente', () => {
    expect(() => assertAllowed('agent', 'gtm', 'gtm_built_in_variable', { action: 'create' })).not.toThrow();
    expect(() => assertAllowed('publish', 'gtm', 'gtm_built_in_variable', { action: 'create' })).toThrow();
    expect(() => assertAllowed('sync', 'gtm', 'gtm_built_in_variable', { action: 'create' })).toThrow();
  });

  it('publicar solo existe en el camino de publicación', () => {
    expect(() => assertAllowed('publish', 'gtm', 'gtm_version', { action: 'publish' })).not.toThrow();
    expect(() => assertAllowed('sync', 'gtm', 'gtm_version', { action: 'publish' })).toThrow();
    expect(() => assertAllowed('publish', 'gtm', 'gtm_tag', { action: 'create' })).toThrow();
  });

  it('no sale ninguna llamada hacia Stape si la operación no está permitida', async () => {
    const transport = vi.fn<Transport>();
    const call = createGateway(transport);
    await expect(call('agent', USER, 'gtm', 'gtm_version', { action: 'publish' })).rejects.toThrow(/no se permite/i);
    expect(transport).not.toHaveBeenCalled();
  });

  it('traduce los errores de la herramienta sin mostrar el texto de Google', async () => {
    const call = createGateway(async () => ({ isError: true, content: [{ type: 'text', text: '429 quota exceeded for token abc' }] }));
    const error = await call('agent', USER, 'gtm', 'gtm_tag', { action: 'list' }).catch((reason: unknown) => reason);
    expect(error).toMatchObject({ code: 'GTM_QUOTA_EXCEEDED', retryable: true });
    expect((error as Error).message).not.toContain('abc');
  });
});

describe('almacén', () => {
  it('guarda el acceso cifrado', async () => {
    await connect('gtm');
    const folder = path.join(directory, 'stape');
    const [file] = await readdir(folder);
    expect(await readFile(path.join(folder, file), 'utf8')).not.toContain(TOKENS.access_token);
    expect((await readRecord(USER)).gtm?.tokens?.access_token).toBe(TOKENS.access_token);
  });
});

describe('conexión con una sola cuenta', () => {
  const authorize: Authorize = async (provider: OAuthClientProvider, options) => {
    if (!options.authorizationCode) {
      await provider.redirectToAuthorization(new URL(`https://stape.example/authorize?state=${await provider.state?.()}`));
      return 'REDIRECT';
    }
    await provider.saveTokens(TOKENS);
    return 'AUTHORIZED';
  };
  const answeringAs = (email: string): StapeCall => vi.fn(async () => ({ email }));

  async function authorizeWith(email: string, call = answeringAs(email)) {
    const connections = createConnections(authorize, call);
    const { authorizationUrl } = await connections.begin(USER, EMAIL, 'gtm');
    const state = new URL(authorizationUrl!).searchParams.get('state')!;
    return { connections, state };
  }

  it('acepta la cuenta del mismo correo, sin distinguir mayúsculas', async () => {
    const { connections, state } = await authorizeWith(EMAIL.toUpperCase());
    await connections.finish(state, 'codigo');
    expect(await connections.status(USER)).toEqual({ gtm: 'connected', ga4: 'disconnected' });
  });

  it('rechaza otra cuenta y borra su acceso', async () => {
    const { connections, state } = await authorizeWith('otra@example.com');
    await expect(connections.finish(state, 'codigo')).rejects.toThrow(/Autorizaste con otra@example\.com\. Solo se admite persona@example\.com/);
    expect((await connections.errors(USER)).gtm).toMatch(/otra@example\.com/);
    expect(await connections.status(USER)).toEqual({ gtm: 'disconnected', ga4: 'disconnected' });
    expect((await readRecord(USER)).gtm?.tokens).toBeUndefined();
  });

  it('olvida el motivo del rechazo al volver a intentarlo', async () => {
    const { connections, state } = await authorizeWith('otra@example.com');
    await expect(connections.finish(state, 'codigo')).rejects.toThrow();
    await connections.begin(USER, EMAIL, 'gtm');
    expect(await connections.errors(USER)).toEqual({});
  });

  it('descarta el acceso si no puede comprobar el correo', async () => {
    const failing: StapeCall = async () => {
      throw new Error('sin red');
    };
    const { connections, state } = await authorizeWith(EMAIL, failing);
    await expect(connections.finish(state, 'codigo')).rejects.toThrow('sin red');
    expect((await readRecord(USER)).gtm?.tokens).toBeUndefined();
  });

  it('usa el state una sola vez y rechaza uno desconocido', async () => {
    const { connections, state } = await authorizeWith(EMAIL);
    await connections.finish(state, 'codigo');
    await expect(connections.finish(state, 'codigo')).rejects.toThrow(/venció/);
    await expect(connections.finish('inventado', 'codigo')).rejects.toThrow(/venció/);
  });

  it('quien abandona el primer intento sigue como desconectado', async () => {
    const { connections } = await authorizeWith(EMAIL);
    expect(await connections.status(USER)).toEqual({ gtm: 'disconnected', ga4: 'disconnected' });
  });

  it('se registra de nuevo si cambió la dirección de retorno', async () => {
    const register = (port: string) =>
      updateRecord(USER, (record) => {
        record.gtm = { clientInformation: { client_id: 'anterior', redirect_uris: [`http://127.0.0.1:${port}/api/google/callback`] } };
      });
    process.env.PORT = '4100';
    try {
      await register('4100');
      await createConnections(authorize, answeringAs(EMAIL)).begin(USER, EMAIL, 'gtm');
      expect((await readRecord(USER)).gtm?.clientInformation?.client_id).toBe('anterior');
      await register('3999');
      await createConnections(authorize, answeringAs(EMAIL)).begin(USER, EMAIL, 'gtm');
      expect((await readRecord(USER)).gtm?.clientInformation).toBeUndefined();
    } finally {
      delete process.env.PORT;
    }
  });

  it('desconectar un servicio no toca el otro y borra solo lo suyo', async () => {
    await connect('gtm', 'ga4');
    await updateRecord(USER, (record) => {
      record.snapshot = {
        syncedAt: '2026-12-05T10:00:00.000Z',
        gtm: [{ accountId: '1', name: 'GTM', containers: [] }],
        ga4: [{ accountId: '2', name: 'GA4', properties: [] }],
      };
    });
    const connections = createConnections(authorize, answeringAs(EMAIL));
    await connections.disconnect(USER, 'gtm');
    let record = await readRecord(USER);
    expect(record.gtm).toBeUndefined();
    expect(record.ga4?.tokens?.access_token).toBe(TOKENS.access_token);
    expect(record.snapshot).toMatchObject({ gtm: [], ga4: [{ name: 'GA4' }] });

    await connections.disconnect(USER, 'ga4');
    record = await readRecord(USER);
    expect(record).toEqual({});
  });
});

describe('cuenta admitida en cada modo', () => {
  const jwt = (claims: Record<string, unknown>) =>
    `cabecera.${Buffer.from(JSON.stringify({ upstream_claims: claims })).toString('base64url')}.firma`;
  const verifiedJwt = (email: string) => jwt({ email, verified_email: true });

  async function authorize(server: 'gtm' | 'ga4', email: string, accessToken = verifiedJwt(email)) {
    const fake: Authorize = async (provider, options) => {
      if (!options.authorizationCode) {
        await provider.redirectToAuthorization(new URL(`https://stape.example/authorize?state=${await provider.state?.()}`));
        return 'REDIRECT';
      }
      await provider.saveTokens({ access_token: accessToken, token_type: 'Bearer' });
      return 'AUTHORIZED';
    };
    const connections = createConnections(fake, async () => ({ email }));
    const { authorizationUrl } = await connections.begin(USER, EMAIL, server);
    const finish = connections.finish(new URL(authorizationUrl!).searchParams.get('state')!, 'codigo');
    return { connections, finish };
  }

  it('lee el correo del acceso solo si Google lo dio por verificado', () => {
    expect(emailFromAccessToken(verifiedJwt(EMAIL))).toBe(EMAIL);
    expect(emailFromAccessToken(jwt({ email: EMAIL, verified_email: false }))).toBeNull();
    expect(emailFromAccessToken('opaco')).toBeNull();
    expect(emailFromAccessToken('a.bnVsbA.c')).toBeNull();
  });

  it('en producción Analytics también exige el correo de la persona', async () => {
    const other = await authorize('ga4', 'otra@example.com');
    await expect(other.finish).rejects.toThrow(/Autorizaste con otra@example\.com\. Solo se admite/);
    expect((await readRecord(USER)).ga4?.tokens).toBeUndefined();

    const own = await authorize('ga4', EMAIL);
    await own.finish;
    expect((await own.connections.status(USER)).ga4).toBe('connected');
  });

  it('en producción rechaza Analytics si no se puede leer el correo', async () => {
    const { finish } = await authorize('ga4', EMAIL, 'opaco');
    await expect(finish).rejects.toThrow(/No se pudo comprobar/);
    expect((await readRecord(USER)).ga4?.tokens).toBeUndefined();
  });

  it.each(['gtm', 'ga4'] as const)('en pruebas %s admite otra cuenta, pero no sirve al pasar a producción', async (server) => {
    vi.stubEnv('GTM_AGENT_GOOGLE_ANY_ACCOUNT', 'enabled');
    const { connections, finish } = await authorize(server, 'otra@example.com');
    await finish;
    expect((await connections.status(USER))[server]).toBe('connected');
    expect((await connections.accounts(USER))[server]).toBe('otra@example.com');
    expect(canSend((await readRecord(USER))[server], 'get_account_summaries')).toBe(true);

    vi.stubEnv('GTM_AGENT_GOOGLE_ANY_ACCOUNT', '');
    expect((await connections.status(USER))[server]).toBe('reconnect');
    expect(canSend((await readRecord(USER))[server], 'get_account_summaries')).toBe(false);
  });

  it('en pruebas no muestra un rechazo anterior', async () => {
    const { connections, finish } = await authorize('ga4', 'otra@example.com');
    await expect(finish).rejects.toThrow();
    expect((await connections.errors(USER)).ga4).toBeDefined();
    vi.stubEnv('GTM_AGENT_GOOGLE_ANY_ACCOUNT', 'enabled');
    expect(await connections.errors(USER)).toEqual({});
  });

  it('la variable de pruebas no tiene efecto en producción', () => {
    vi.stubEnv('GTM_AGENT_GOOGLE_ANY_ACCOUNT', 'enabled');
    vi.stubEnv('NODE_ENV', 'production');
    expect(anyGoogleAccountAllowed()).toBe(false);
  });
});

describe('Sincronizar', () => {
  const google: StapeCall = vi.fn(async (_path, _user, _server, tool, args = {}) => {
    if (tool === 'gtm_account') return { account: [{ accountId: '10', name: 'Cuenta' }] };
    if (tool === 'gtm_container') {
      return args.page === 1
        ? { data: [{ containerId: '1', publicId: 'GTM-AAA', name: 'Web', usageContext: ['web'] }], pagination: { hasNextPage: true } }
        : { data: [{ containerId: '2', publicId: 'GTM-BBB', name: 'Servidor', usageContext: ['server'] }], pagination: { hasNextPage: false } };
    }
    // Forma real del servidor de Analytics: una lista directa.
    return [{ account: 'accounts/20', display_name: 'Analítica', property_summaries: [{ property: 'properties/30', display_name: 'Sitio' }] }];
  });
  const clock = () => new Date('2026-12-05T10:00:00Z');

  it('reúne cuentas, contenedores web y propiedades, y guarda la fecha', async () => {
    await connect('gtm', 'ga4');
    const sync = createSync(google, clock);
    const { snapshot, failed } = await sync.sync(USER);
    expect(failed).toEqual([]);
    expect(snapshot).toEqual({
      syncedAt: '2026-12-05T10:00:00.000Z',
      gtm: [{ accountId: '10', name: 'Cuenta', containers: [{ containerId: '1', publicId: 'GTM-AAA', name: 'Web' }] }],
      ga4: [{ accountId: '20', name: 'Analítica', properties: [{ propertyId: '30', name: 'Sitio' }] }],
    });
    expect(await sync.snapshot(USER)).toEqual(snapshot);
  });

  it('conserva lo anterior del servicio que falla e informa cuál fue', async () => {
    await connect('gtm', 'ga4');
    await createSync(google, clock).sync(USER);
    const gtmDown = createGateway(async (_user, server) =>
      server === 'gtm'
        ? { isError: true, content: [{ type: 'text', text: '500' }] }
        : { content: [{ type: 'text', text: JSON.stringify({ result: [] }) }] }
    );
    const { snapshot, failed } = await createSync(gtmDown, clock).sync(USER);
    expect(failed.map((item) => item.server)).toEqual(['gtm']);
    expect(snapshot.gtm).toHaveLength(1);
    expect(snapshot.ga4).toEqual([]);
  });

  it('no presenta como vacía una respuesta de Analytics que no entiende', async () => {
    await connect('ga4');
    const { failed } = await createSync(async () => ({ otra: 'forma' }), clock).sync(USER);
    expect(failed).toEqual([{ server: 'ga4', message: expect.stringMatching(/no se pudo leer/) }]);
  });

  it('pide conectar si no hay ninguna conexión', async () => {
    await expect(createSync(google, clock).sync(USER)).rejects.toThrow(/Vuelve a conectar/);
  });
});
