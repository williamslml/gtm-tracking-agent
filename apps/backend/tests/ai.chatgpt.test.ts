import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { streamText } from 'ai';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getModel } from '../src/ai/adapter.js';
import { createChatGpt } from '../src/ai/chatgpt.js';

const USER = 'user-1';
let directory: string;
let time: number;

beforeEach(async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), 'gtm-agent-chatgpt-'));
  process.env.GTM_AGENT_DATA_DIR = directory;
  process.env.PORT = '4555';
  time = 1_000_000;
});
afterEach(async () => {
  delete process.env.GTM_AGENT_DATA_DIR;
  delete process.env.PORT;
  vi.unstubAllGlobals();
  await rm(directory, { recursive: true, force: true });
});

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const idToken = (claims: object) => `x.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.y`;
const GRANTED = 'openid email offline_access resource.invoke chatgpt.tokens.use.direct';

function setup(handler: (url: string, form: URLSearchParams, init?: RequestInit) => Response) {
  const fetchImpl = vi.fn(async (input: string | URL | Request, init?: RequestInit) =>
    handler(String(input), new URLSearchParams(typeof init?.body === 'string' ? init.body : ''), init)
  );
  return { chat: createChatGpt({ fetch: fetchImpl as unknown as typeof fetch, now: () => time }), fetchImpl };
}

const tokens = (extra: object = {}) => ({ access_token: 'acceso-1', refresh_token: 'renovar-1', expires_in: 3600, scope: GRANTED, ...extra });

async function connect(chat: ReturnType<typeof createChatGpt>) {
  const { authorizationUrl } = await chat.begin(USER);
  const url = new URL(authorizationUrl);
  await chat.finish({ state: url.searchParams.get('state')!, code: 'codigo', clientId: 'oaiapp_123' });
  return url;
}

describe('autorización con ChatGPT', () => {
  it('pide el registro dinámico con PKCE y retorno a 127.0.0.1', async () => {
    const { chat } = setup(() => json({}));
    const url = new URL((await chat.begin(USER)).authorizationUrl);
    expect(url.origin + url.pathname).toBe('https://auth.openai.com/api/accounts/authorize');
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      client_id: 'dynamic_agent_client',
      response_type: 'code',
      redirect_uri: 'http://127.0.0.1:4555/auth/callback',
      resource: 'https://api.openai.com/v1',
      code_challenge_method: 'S256',
    });
    expect(url.searchParams.get('scope')).toContain('chatgpt.tokens.use.direct');
    expect(url.searchParams.get('ext_agent_host_id')).toMatch(/^urn:uuid:/);
    expect(url.searchParams.get('agent_name_hint')).toBeTruthy();
  });

  it('canjea con el identificador emitido y guarda el acceso cifrado', async () => {
    const forms: URLSearchParams[] = [];
    const { chat } = setup((_url, form) => {
      forms.push(form);
      return json(tokens({ id_token: idToken({ email: 'persona@example.com' }) }));
    });
    const url = await connect(chat);
    expect(forms[0].get('client_id')).toBe('oaiapp_123');
    expect(forms[0].get('redirect_uri')).toBe(url.searchParams.get('redirect_uri'));
    expect(forms[0].get('code_verifier')).toBeTruthy();
    expect(forms[0].has('client_secret')).toBe(false);
    expect(await chat.status(USER)).toEqual({ connected: true, email: 'persona@example.com' });

    const folder = path.join(directory, 'chatgpt');
    const file = (await readdir(folder)).find((name) => name.endsWith('.enc'))!;
    expect(await readFile(path.join(folder, file), 'utf8')).not.toContain('renovar-1');
  });

  it('al reconectar reutiliza la aplicación y el equipo, sin registrar otra', async () => {
    const { chat } = setup(() => json(tokens()));
    const first = await connect(chat);
    const second = new URL((await chat.begin(USER)).authorizationUrl);
    expect(second.searchParams.get('client_id')).toBe('oaiapp_123');
    expect(second.searchParams.has('agent_name_hint')).toBe(false);
    expect(second.searchParams.get('ext_agent_host_id')).toBe(first.searchParams.get('ext_agent_host_id'));
  });

  it('rechaza una autorización sin el permiso de usar el plan', async () => {
    const { chat } = setup(() => json(tokens({ scope: 'openid email' })));
    await expect(connect(chat)).rejects.toThrow(/plan de ChatGPT/);
    expect((await chat.status(USER)).connected).toBe(false);
  });

  it('usa el state una sola vez y rechaza la cancelación', async () => {
    const { chat, fetchImpl } = setup(() => json(tokens()));
    const state = new URL((await chat.begin(USER)).authorizationUrl).searchParams.get('state')!;
    await expect(chat.finish({ state, error: 'access_denied' })).rejects.toThrow(/No se completó/);
    await expect(chat.finish({ state, code: 'codigo', clientId: 'oaiapp_123' })).rejects.toThrow(/venció/);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('explica que el acceso puede no estar habilitado cuando OpenAI lo rechaza', async () => {
    const { chat } = setup(() => json(tokens()));
    const state = new URL((await chat.begin(USER)).authorizationUrl).searchParams.get('state')!;
    await expect(chat.finish({ state, error: 'unauthorized_client' })).rejects.toThrow(/lista de espera/);
  });

  it('renueva una sola vez aunque lleguen dos solicitudes y guarda el token que rota', async () => {
    const forms: URLSearchParams[] = [];
    let issued = 0;
    const { chat } = setup((_url, form) => {
      forms.push(form);
      issued += 1;
      return json(tokens({ access_token: `acceso-${issued}`, refresh_token: `renovar-${issued}` }));
    });
    await connect(chat);
    time += 3600_000;
    expect(await Promise.all([chat.accessToken(USER), chat.accessToken(USER)])).toEqual(['acceso-2', 'acceso-2']);
    expect(forms).toHaveLength(2);
    time += 3600_000;
    await chat.accessToken(USER);
    expect(forms[2].get('refresh_token')).toBe('renovar-2');
  });

  it('si el permiso fue retirado, queda desconectada y pide volver a conectar', async () => {
    let revoked = false;
    const { chat } = setup(() => (revoked ? json({ error: 'invalid_grant' }, 400) : json(tokens())));
    await connect(chat);
    revoked = true;
    time += 3600_000;
    await expect(chat.accessToken(USER)).rejects.toThrow(/Vuelve a conectarla/);
    expect((await chat.status(USER)).connected).toBe(false);
  });

  it('ofrece solo los modelos que el plan lista', async () => {
    const { chat } = setup((url) =>
      url.endsWith('/models')
        ? json({ data: [{ id: 'modelo-a', visibility: 'list', display_name: 'Modelo A' }, { id: 'oculto', visibility: 'hide' }] })
        : json(tokens())
    );
    await connect(chat);
    expect(await chat.models(USER)).toEqual([{ id: 'modelo-a', name: 'Modelo A' }]);
  });

  it('desconectar revoca en OpenAI y borra lo guardado', async () => {
    const calls: string[] = [];
    const { chat } = setup((url) => {
      calls.push(url);
      return url.includes('openid-configuration') ? json({ revocation_endpoint: 'https://auth.openai.com/revoke' }) : json(tokens());
    });
    await connect(chat);
    await chat.disconnect(USER);
    expect(calls).toContain('https://auth.openai.com/revoke');
    expect((await chat.status(USER)).connected).toBe(false);
  });

  it('llama a la API de respuestas con store desactivado y transmisión', async () => {
    const requests: Array<{ url: string; body: Record<string, unknown>; authorization: string | null }> = [];
    vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
      requests.push({
        url: String(input),
        body: JSON.parse(String(init?.body)) as Record<string, unknown>,
        authorization: new Headers(init?.headers).get('authorization'),
      });
      return new Response('data: [DONE]\n\n', { status: 200, headers: { 'content-type': 'text/event-stream' } });
    });
    const result = streamText({ model: getModel({ provider: 'chatgpt', selectedModel: 'modelo-a', apiKey: 'token-de-prueba' }), prompt: 'hola' });
    await result.consumeStream();
    expect(requests[0]).toMatchObject({ url: 'https://api.openai.com/v1/responses', authorization: 'Bearer token-de-prueba' });
    expect(requests[0].body).toMatchObject({ model: 'modelo-a', store: false, stream: true });
  });
});
