/** Conexión OAuth completa contra el receptor local real; solo se sustituye a Stape. */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { networkInterfaces } from 'node:os';
import type { OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { setKeyProtectorForTests } from '../src/lib/crypto.js';
import { dataDir, dataPath } from '../src/lib/data-dir.js';
import { AppError } from '../src/lib/errors.js';
import { childLogger } from '../src/lib/logger.js';
import { emailFromAccessToken } from '../src/stape/account.js';
import { openCallbackServer } from '../src/stape/callback-server.js';
import { createConnections, type Authorize } from '../src/stape/connection.js';
import type { StapeCall } from '../src/stape/gateway.js';
import { StoredOAuthProvider } from '../src/stape/oauth-provider.js';
import { readRecord, updateRecord } from '../src/stape/store.js';

// En las pruebas el registro está apagado y escribe en el descriptor 2: se sustituye por uno que sí se puede leer.
const logged = vi.hoisted((): string[] => []);
vi.mock('../src/lib/logger.js', async () => {
  const { default: pino } = await import('pino');
  const logger = pino({ level: 'trace' }, { write: (line: string) => void logged.push(line) });
  return { logger, childLogger: (scope: string) => logger.child({ scope }) };
});

const EMAIL = 'persona@example.com';
const jwt = (email: string, verified = true) =>
  `cabecera.${Buffer.from(JSON.stringify({ upstream_claims: { email, verified_email: verified } })).toString('base64url')}.firma-secreta`;
const tokensFor = (email: string) => ({
  access_token: jwt(email),
  refresh_token: 'renovacion-secreta',
  token_type: 'Bearer',
  expires_in: 3600,
});

/** Lo que hace `auth` del SDK, sin red. */
const authorizeAs =
  (email: string, accessToken = jwt(email)): Authorize =>
  async (provider: OAuthClientProvider, { authorizationCode }) => {
    if (!authorizationCode) {
      if (!(await provider.clientInformation())) {
        await provider.saveClientInformation!({ client_id: 'cliente', redirect_uris: [String(provider.redirectUrl)] });
      }
      await provider.saveCodeVerifier('verificador-secreto');
      const url = new URL('https://stape.example/authorize');
      url.searchParams.set('state', (await provider.state!()) as string);
      url.searchParams.set('redirect_uri', String(provider.redirectUrl));
      await provider.redirectToAuthorization(url);
      return 'REDIRECT';
    }
    expect(await provider.codeVerifier()).toBe('verificador-secreto');
    await provider.saveTokens({ ...tokensFor(email), access_token: accessToken });
    return 'AUTHORIZED';
  };
const answering =
  (email: string): StapeCall =>
  async () => ({ email });

type Connections = ReturnType<typeof createConnections>;
const opened: Connections[] = [];
function connectionsAs(
  email = EMAIL,
  call: StapeCall = answering(email),
  authorize: Authorize = authorizeAs(email)
): Connections {
  const connections = createConnections(authorize, call);
  opened.push(connections);
  return connections;
}
afterEach(async () => {
  await Promise.all(opened.splice(0).map((connections) => connections.closeAll()));
});

async function start(connections: Connections, server: 'gtm' | 'ga4' = 'gtm') {
  const attempt = await connections.begin(server);
  const url = new URL(attempt.authorizationUrl);
  const callback = (query: Record<string, string>) =>
    `${url.searchParams.get('redirect_uri')}?${new URLSearchParams(query)}`;
  return {
    ...attempt,
    state: url.searchParams.get('state')!,
    redirect: url.searchParams.get('redirect_uri')!,
    callback,
  };
}
describe('cambio de cuenta', () => {
  it('lo leído con la cuenta anterior no queda como si fuera de la nueva', async () => {
    await connect(connectionsAs());
    await updateRecord((record) => {
      record.snapshot = {
        syncedAt: '2026-01-01T00:00:00Z',
        gtm: [{ accountId: '1', name: 'Anterior', containers: [] }],
        ga4: [],
      };
    });
    await connect(connectionsAs('otra@example.com'));
    expect((await readRecord()).snapshot?.gtm).toEqual([]);
  });
});

const connect = async (connections: Connections, server: 'gtm' | 'ga4' = 'gtm') => {
  const { state, callback, completed } = await start(connections, server);
  const response = await fetch(callback({ state, code: 'codigo' }));
  return { response, completed };
};

/** Petición sin las correcciones que `fetch` le hace a la dirección. */
const raw = (port: string, path: string, headers: Record<string, string> = {}, method = 'GET') =>
  new Promise<number>((resolve, reject) => {
    request({ host: '127.0.0.1', port, path, method, headers }, (response) => {
      response.resume();
      resolve(response.statusCode!);
    })
      .on('error', reject)
      .end();
  });

describe('receptor de la autorización', () => {
  it('conecta, muestra el correo y se cierra', async () => {
    const connections = connectionsAs();
    const { state, callback, completed } = await start(connections);
    const response = await fetch(callback({ state, code: 'codigo' }));
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('content-security-policy')).toBe("default-src 'none'");
    await expect(completed).resolves.toEqual({ email: EMAIL });
    expect((await connections.status()).gtm).toEqual({ state: 'connected', email: EMAIL });
    await expect(fetch(callback({ state, code: 'codigo' }))).rejects.toThrow();
  });

  it('solo escucha en 127.0.0.1', async () => {
    const { redirect } = await start(connectionsAs());
    const { hostname, port } = new URL(redirect);
    expect(hostname).toBe('127.0.0.1');
    const others = Object.values(networkInterfaces())
      .flat()
      .filter((item) => item && item.family === 'IPv4' && !item.internal);
    for (const other of others) {
      await expect(
        fetch(`http://${other!.address}:${port}/`, { signal: AbortSignal.timeout(1_500) })
      ).rejects.toThrow();
    }
  });

  it('un state desconocido no gasta el intento ni guarda nada', async () => {
    const connections = connectionsAs();
    const { state, callback, completed } = await start(connections);
    for (const wrong of ['', 'inventado', 'x'.repeat(state.length), 'ñ'.repeat(state.length)]) {
      expect((await fetch(callback({ state: wrong, code: 'codigo' }))).status).toBe(400);
    }
    expect((await readRecord()).gtm?.tokens).toBeUndefined();
    expect((await fetch(callback({ state, code: 'codigo' }))).status).toBe(200);
    await completed;
  });

  it('el state vale una sola vez, aunque lleguen dos a la vez', async () => {
    const calls = vi.fn();
    const authorize = authorizeAs(EMAIL);
    const connections = connectionsAs(EMAIL, answering(EMAIL), async (provider, options) => {
      if (options.authorizationCode) {
        calls(options.authorizationCode);
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      return authorize(provider, options);
    });
    const { state, callback, completed } = await start(connections);
    const statuses = await Promise.all(
      ['uno', 'dos'].map(async (code) => (await fetch(callback({ state, code }))).status)
    );
    expect(statuses.sort()).toEqual([200, 400]);
    await completed;
    expect(calls).toHaveBeenCalledTimes(1);
  });

  it('una petición mal formada, otra ruta, otro método u otro Host no tumban el servidor', async () => {
    const { redirect, state, callback, completed } = await start(connectionsAs());
    const { port } = new URL(redirect);
    const path = `/google/callback?state=${state}&code=codigo`;
    expect(await raw(port, '//')).toBe(404);
    expect(await raw(port, '//[')).toBe(404);
    expect(await raw(port, '/otra')).toBe(404);
    expect(await raw(port, path, {}, 'POST')).toBe(404);
    // Un sitio que apunta su dominio a 127.0.0.1 llega con su propio Host.
    expect(await raw(port, path, { Host: `sitio.example:${port}` })).toBe(404);
    expect((await fetch(callback({ state, code: 'codigo' }))).status).toBe(200);
    await completed;
  });

  it('si la persona rechaza el permiso, lo dice y no guarda acceso', async () => {
    const { state, callback, completed } = await start(connectionsAs());
    const rejected = expect(completed).rejects.toThrow(/No se dio el permiso/);
    const response = await fetch(callback({ state, error: 'access_denied', error_description: '<script>x</script>' }));
    expect(response.status).toBe(400);
    expect(await response.text()).not.toContain('<script>');
    await rejected;
    expect((await readRecord()).gtm?.tokens).toBeUndefined();
  });

  it('vence y se cierra', async () => {
    const onAbandoned = vi.fn();
    const onCode = vi.fn(async () => undefined);
    const receiver = await openCallbackServer({ state: 'estado', ttlMs: 50, onCode, onAbandoned });
    await vi.waitFor(() => expect(onAbandoned).toHaveBeenCalledTimes(1));
    expect(onAbandoned.mock.calls[0]![0].message).toMatch(/venció/);
    await expect(fetch(`${receiver.redirectUrl}?state=estado&code=x`)).rejects.toThrow();
    expect(onCode).not.toHaveBeenCalled();
  });
});

describe('intentos de conexión', () => {
  it('cancelar cierra el receptor y avisa a quien esperaba', async () => {
    const connections = connectionsAs();
    const { state, callback, completed } = await start(connections);
    const rejected = expect(completed).rejects.toThrow(/canceló/);
    await connections.cancel('gtm');
    await rejected;
    await expect(fetch(callback({ state, code: 'codigo' }))).rejects.toThrow();
  });

  it('un intento nuevo termina el anterior y su state deja de servir', async () => {
    const connections = connectionsAs();
    const first = await start(connections);
    const rejected = expect(first.completed).rejects.toThrow(/canceló/);
    const second = await start(connections);
    await rejected;
    expect(second.state).not.toBe(first.state);
    expect((await fetch(second.callback({ state: first.state, code: 'codigo' }))).status).toBe(400);
    expect((await fetch(second.callback({ state: second.state, code: 'codigo' }))).status).toBe(200);
  });

  describe('con una conexión anterior', () => {
    const OTHER = 'otra@example.com';
    /** Conecta y abre un segundo intento, con otra cuenta. */
    async function reconnecting(second: Connections = connectionsAs(OTHER)) {
      await connect(connectionsAs());
      const before = (await readRecord()).gtm;
      return { before, connections: second, attempt: await start(second) };
    }

    it('cancelar el intento la deja como estaba', async () => {
      const { before, connections, attempt } = await reconnecting();
      const rejected = expect(attempt.completed).rejects.toThrow(/canceló/);
      await connections.cancel('gtm');
      await rejected;
      expect((await readRecord()).gtm).toEqual(before);
      expect((await connections.status()).gtm).toEqual({ state: 'connected', email: EMAIL });
    });

    it('rechazar el permiso en Google la deja como estaba', async () => {
      const { before, attempt } = await reconnecting();
      const rejected = expect(attempt.completed).rejects.toThrow(/No se dio el permiso/);
      await fetch(attempt.callback({ state: attempt.state, error: 'access_denied' }));
      await rejected;
      expect((await readRecord()).gtm).toEqual(before);
    });

    it('si no se sabe de quién es el acceso nuevo, se descarta y vuelve el anterior', async () => {
      const { before, attempt } = await reconnecting(connectionsAs(OTHER, async () => ({})));
      const rejected = expect(attempt.completed).rejects.toThrow(/No se pudo comprobar/);
      await fetch(attempt.callback({ state: attempt.state, code: 'codigo' }));
      await rejected;
      expect((await readRecord()).gtm).toEqual(before);
    });

    it('dos intentos seguidos sin terminar tampoco la pierden', async () => {
      const { before, connections, attempt } = await reconnecting();
      attempt.completed.catch(() => undefined);
      await start(connections);
      await connections.cancel('gtm');
      expect((await readRecord()).gtm).toEqual(before);
    });

    it('desconectar no la recupera', async () => {
      const { connections } = await reconnecting();
      await connections.disconnect('gtm');
      expect((await readRecord()).gtm).toBeUndefined();
    });

    it('si otra sesión conectó o desconectó mientras tanto, manda lo de esa sesión', async () => {
      const { connections } = await reconnecting();
      await connect(connectionsAs('tercera@example.com'));
      await connections.cancel('gtm');
      expect((await readRecord()).gtm?.email).toBe('tercera@example.com');

      const again = connectionsAs(OTHER);
      await start(again);
      await connectionsAs().disconnect('gtm');
      await again.cancel('gtm');
      expect((await readRecord()).gtm).toBeUndefined();
    });
  });

  it('cancelar un servicio no toca el acceso guardado del otro', async () => {
    const connections = connectionsAs();
    await connect(connections, 'ga4');
    await start(connections, 'gtm');
    await connections.cancel('gtm');
    expect((await connections.status()).ga4.state).toBe('connected');
  });

  it('se registra de nuevo cuando cambia el puerto', async () => {
    await updateRecord((record) => {
      record.gtm = {
        clientInformation: { client_id: 'anterior', redirect_uris: ['http://127.0.0.1:1/google/callback'] },
      };
    });
    const { redirect } = await start(connectionsAs());
    expect((await readRecord()).gtm?.clientInformation).toEqual({ client_id: 'cliente', redirect_uris: [redirect] });
  });

  it('no entrega una dirección de autorización que no sea https', async () => {
    const connections = connectionsAs(EMAIL, answering(EMAIL), async (provider) => {
      await provider.redirectToAuthorization(new URL('http://stape.example/authorize'));
      return 'REDIRECT';
    });
    await expect(connections.begin('gtm')).rejects.toMatchObject({ code: 'EXTERNAL_SERVICE_ERROR' });
  });

  it('usa PKCE con S256 y registro público contra el flujo real del SDK', async () => {
    const requests: Array<{ url: string; body: string }> = [];
    const json = (value: unknown, status = 200) =>
      new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });
    const realFetch = globalThis.fetch;
    vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.startsWith('http://127.0.0.1')) return realFetch(input, init);
      const sent = init?.body;
      const body = typeof sent === 'string' || sent instanceof URLSearchParams ? sent.toString() : '';
      requests.push({ url, body });
      if (url.includes('oauth-protected-resource')) return new Response('', { status: 404 });
      if (url.includes('.well-known')) {
        return json({
          issuer: 'https://gtm-mcp.stape.io',
          authorization_endpoint: 'https://gtm-mcp.stape.io/authorize',
          token_endpoint: 'https://gtm-mcp.stape.io/token',
          registration_endpoint: 'https://gtm-mcp.stape.io/register',
          response_types_supported: ['code'],
          code_challenge_methods_supported: ['S256'],
        });
      }
      if (url.endsWith('/register')) return json({ ...JSON.parse(body), client_id: 'registrado' }, 201);
      if (url.endsWith('/token')) return json(tokensFor(EMAIL));
      throw new Error(`Petición inesperada: ${url}`);
    });
    try {
      const connections = createConnections(undefined, answering(EMAIL));
      opened.push(connections);
      const attempt = await connections.begin('gtm');
      const url = new URL(attempt.authorizationUrl);
      expect(url.searchParams.get('code_challenge_method')).toBe('S256');
      expect(url.searchParams.get('code_challenge')).toMatch(/^[\w-]{43}$/);
      expect(url.searchParams.get('state')).toMatch(/^[\w-]{43}$/);
      const verifier = (await readRecord()).gtm!.codeVerifier!;
      expect(attempt.authorizationUrl).not.toContain(verifier);
      expect(
        (await fetch(`${url.searchParams.get('redirect_uri')}?state=${url.searchParams.get('state')}&code=codigo`))
          .status
      ).toBe(200);
      await expect(attempt.completed).resolves.toEqual({ email: EMAIL });
      const exchange = new URLSearchParams(requests.find((item) => item.url.endsWith('/token'))!.body);
      expect(exchange.get('code_verifier')).toBe(verifier);
      expect(JSON.parse(requests.find((item) => item.url.endsWith('/register'))!.body)).toMatchObject({
        token_endpoint_auth_method: 'none',
      });
      // El verificador es de un solo uso.
      expect((await readRecord()).gtm!.codeVerifier).toBeUndefined();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('cuentas de Google', () => {
  it('lee el correo de Analytics solo si Google lo dio por verificado', () => {
    expect(emailFromAccessToken(jwt(EMAIL))).toBe(EMAIL);
    expect(emailFromAccessToken(jwt(EMAIL, false))).toBeNull();
    expect(emailFromAccessToken('opaco')).toBeNull();
    expect(emailFromAccessToken('a.bnVsbA.c')).toBeNull();
    expect(emailFromAccessToken(undefined)).toBeNull();
  });

  it.each([
    ['gtm', async () => ({}), jwt(EMAIL), /No se pudo comprobar/],
    ['gtm', async () => Promise.reject(new Error('sin red')), jwt(EMAIL), /sin red/],
    ['ga4', async () => ({}), 'opaco', /No se pudo comprobar/],
  ] as Array<['gtm' | 'ga4', StapeCall, string, RegExp]>)(
    'descarta el acceso de %s si no se sabe de quién es',
    async (server, call, accessToken, message) => {
      const connections = connectionsAs(EMAIL, call, authorizeAs(EMAIL, accessToken));
      const { state, callback, completed } = await start(connections, server);
      const rejected = expect(completed).rejects.toThrow(message);
      expect((await fetch(callback({ state, code: 'codigo' }))).status).toBe(400);
      await rejected;
      expect((await readRecord())[server]).toBeUndefined();
      expect((await connections.status())[server].state).toBe('disconnected');
    }
  );

  it('con cuentas distintas detiene lo que combina las dos', async () => {
    const connections = connectionsAs();
    await connect(connections, 'gtm');
    await expect(connections.requireSameAccount()).rejects.toMatchObject({ code: 'GA4_PERMISSION_DENIED' });
    await connect(connectionsAs('otra@example.com'), 'ga4');
    await expect(connections.requireSameAccount()).rejects.toThrow(
      /persona@example\.com y Analytics usa otra@example\.com/
    );
    await connect(connectionsAs('PERSONA@example.com'), 'ga4');
    await expect(connections.requireSameAccount()).resolves.toBeUndefined();
  });

  it('sin conexión, o con una vencida, pide conectar', async () => {
    const connections = connectionsAs();
    await expect(connections.requireGtmEmail()).rejects.toMatchObject({ code: 'GTM_PERMISSION_DENIED' });
    await connect(connections);
    await expect(connections.requireGtmEmail()).resolves.toBe(EMAIL);
    await updateRecord((record) => {
      record.gtm!.needsReconnect = true;
    });
    expect((await connections.status()).gtm.state).toBe('reconnect');
    await expect(connections.requireGtmEmail()).rejects.toMatchObject({ code: 'GTM_PERMISSION_DENIED' });
  });
});

describe('desconectar', () => {
  it('borra solo lo de ese servicio y, sin ninguno, el archivo', async () => {
    const connections = connectionsAs();
    await connect(connections, 'gtm');
    await connect(connections, 'ga4');
    await updateRecord((record) => {
      record.snapshot = {
        syncedAt: '2026-01-01T00:00:00.000Z',
        gtm: [{ accountId: '1', name: 'GTM', containers: [] }],
        ga4: [{ accountId: '2', name: 'GA4', properties: [] }],
      };
    });
    await connections.disconnect('gtm');
    const record = await readRecord();
    expect(record.gtm).toBeUndefined();
    expect(record.ga4?.tokens).toBeDefined();
    expect(record.snapshot).toMatchObject({ gtm: [], ga4: [{ name: 'GA4' }] });
    await connections.disconnect('ga4');
    expect(readdirSync(dataDir())).not.toContain('google.enc');
  });

  it('corta una autorización en curso', async () => {
    const connections = connectionsAs();
    const { state, callback, completed } = await start(connections);
    const rejected = expect(completed).rejects.toThrow(/canceló/);
    await connections.disconnect('gtm');
    await rejected;
    await expect(fetch(callback({ state, code: 'codigo' }))).rejects.toThrow();
  });
});

describe('almacenamiento', () => {
  const everyFile = () =>
    readdirSync(dataDir(), { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => readFileSync(`${entry.parentPath}/${entry.name}`, 'utf8'))
      .join('\n');

  it('ningún archivo ni registro lleva el acceso, la renovación, el verificador o el correo en claro', async () => {
    const written: string[] = [];
    const spies = [process.stdout, process.stderr].map((stream) =>
      vi.spyOn(stream, 'write').mockImplementation((text) => (written.push(String(text)), true))
    );
    logged.length = 0;
    // Si el registro dejara de capturarse, la prueba no vería nada y pasaría siempre.
    childLogger('prueba').trace('control del registro');
    const connections = connectionsAs();
    const { state } = await start(connections);
    const during = everyFile();
    await connect(connections);
    for (const spy of spies) spy.mockRestore();
    expect(logged.join('')).toContain('control del registro');
    for (const text of [during, everyFile(), written.join(''), logged.join('')]) {
      for (const secret of [jwt(EMAIL), 'renovacion-secreta', 'verificador-secreto', EMAIL, state])
        expect(text).not.toContain(secret);
    }
    expect((await readRecord()).gtm?.tokens?.refresh_token).toBe('renovacion-secreta');
  });

  it('el estado de la conexión no incluye credenciales', async () => {
    const connections = connectionsAs();
    await connect(connections);
    const shown = JSON.stringify(await connections.status());
    expect(shown).not.toMatch(/secreta|token|verif/i);
  });

  it('un archivo alterado no se acepta, y se puede volver a conectar sin perderlo', async () => {
    const connections = connectionsAs();
    await connect(connections);
    const [iv, tag, body] = readFileSync(dataPath('google.enc'), 'utf8').split(':');
    const altered = Buffer.from(body!, 'base64');
    altered[0]! ^= 1;
    writeFileSync(dataPath('google.enc'), [iv, tag, altered.toString('base64')].join(':'));
    await expect(readRecord()).rejects.toMatchObject({ code: 'CREDENTIALS_UNREADABLE' });
    expect(await connections.status()).toEqual({
      gtm: { state: 'reconnect', email: null },
      ga4: { state: 'reconnect', email: null },
    });

    const { completed } = await connect(connections);
    await expect(completed).resolves.toEqual({ email: EMAIL });
    expect(readdirSync(dataDir()).some((name) => name.startsWith('google.enc.unreadable-'))).toBe(true);
    // La clave seguía sirviendo: no se aparta.
    expect(readdirSync(dataDir()).some((name) => name.startsWith('credentials.key.unreadable-'))).toBe(false);
  });

  it('si Windows no contesta, no se aparta nada de lo guardado', async () => {
    await connect(connectionsAs());
    const timeout = async (): Promise<Buffer> => {
      throw new AppError('CONFIG_ERROR', 'Windows no respondió.', { retryable: true });
    };
    setKeyProtectorForTests({ protect: timeout, unprotect: timeout });
    await expect(connectionsAs().begin('gtm')).rejects.toMatchObject({ code: 'CONFIG_ERROR' });
    expect(readdirSync(dataDir()).filter((name) => name.includes('.unreadable-'))).toEqual([]);
  });

  it('si Windows ya no abre la clave, se puede conectar otra vez', async () => {
    const connections = connectionsAs();
    await connect(connections);
    // Otra cuenta de Windows: lo guardado antes no se descifra, lo nuevo sí.
    const mark = Buffer.from('nueva');
    setKeyProtectorForTests({
      protect: async (secret) => Buffer.concat([mark, secret]),
      unprotect: async (secret) =>
        secret.subarray(0, mark.length).equals(mark) ? secret.subarray(mark.length) : Buffer.alloc(3),
    });
    expect((await connections.status()).gtm.state).toBe('reconnect');
    const { completed } = await connect(connections);
    await expect(completed).resolves.toEqual({ email: EMAIL });
    expect((await connections.status()).gtm.state).toBe('connected');
  });
});

it('sin verificador guardado no se intercambia el código', async () => {
  await expect(new StoredOAuthProvider('gtm', 'http://127.0.0.1:1/google/callback').codeVerifier()).rejects.toThrow(
    /venció/
  );
});
