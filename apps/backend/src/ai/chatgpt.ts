/**
 * «Continuar con ChatGPT»: cada persona usa su propia suscripción. Sigue el
 * flujo oficial para aplicaciones abiertas y locales
 * (https://developers.openai.com/siwc/token-sharing-open-source): registro
 * dinámico, PKCE, sin secreto y retorno a 127.0.0.1.
 *
 * Condiciones de OpenAI que este módulo respeta: la credencial es de una sola
 * persona, se guarda cifrada en su equipo y solo se usa para esta aplicación.
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { APP_NAME } from '../config/app.js';
import { decrypt, encrypt } from '../lib/crypto.js';
import { AppError } from '../lib/errors.js';

export const CHATGPT_API_URL = 'https://api.openai.com/v1';
export const CHATGPT_CALLBACK_PATH = '/auth/callback';

const AUTHORIZE_URL = 'https://auth.openai.com/api/accounts/authorize';
const TOKEN_URL = 'https://auth.openai.com/api/accounts/oauth/token';
const DISCOVERY_URL = 'https://auth.openai.com/.well-known/openid-configuration';
const SCOPES = 'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct';
const PLAN_SCOPE = 'chatgpt.tokens.use.direct';
const PENDING_TTL_MS = 10 * 60_000;
const EXPIRY_MARGIN_MS = 60_000;

interface Stored {
  clientId: string;
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  email: string | null;
}

interface Pending {
  userId: string;
  verifier: string;
  nonce: string;
  redirectUri: string;
  clientId: string | null;
  expiresAt: number;
}

/** La ruta debe coincidir exactamente; solo el puerto puede variar. */
export function chatGptRedirectUri(): string {
  return `http://127.0.0.1:${Number(process.env.PORT ?? 3000)}${CHATGPT_CALLBACK_PATH}`;
}

const directory = () => path.join(process.env.GTM_AGENT_DATA_DIR || path.join(process.cwd(), 'data'), 'chatgpt');
const fileFor = (userId: string) => path.join(directory(), `${createHash('sha256').update(userId, 'utf8').digest('hex')}.enc`);
const reconnect = () => new AppError('CONFIG_ERROR', 'La conexión con ChatGPT venció o no existe. Vuelve a conectarla en Ajustes.');

async function readStored(userId: string): Promise<Stored | null> {
  try {
    return JSON.parse(decrypt(await readFile(fileFor(userId), 'utf8'))) as Stored;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

async function writeStored(userId: string, value: Stored): Promise<void> {
  await mkdir(directory(), { recursive: true });
  const temporary = `${fileFor(userId)}.${randomUUID()}.tmp`;
  await writeFile(temporary, encrypt(JSON.stringify(value)), { encoding: 'utf8', mode: 0o600 });
  await rename(temporary, fileFor(userId));
}

/** Identificador opaco de este equipo, estable entre conexiones. No es un secreto. */
async function hostId(): Promise<string> {
  const file = path.join(directory(), 'host-id');
  try {
    const saved = (await readFile(file, 'utf8')).trim();
    if (saved.startsWith('urn:uuid:')) return saved;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  const created = `urn:uuid:${randomUUID()}`;
  await mkdir(directory(), { recursive: true });
  await writeFile(file, created, 'utf8');
  return created;
}

/** El token de identidad llega directo del proveedor por TLS: solo se lee para mostrar el correo y comprobar el `nonce`. */
function claimsOf(idToken: unknown): { email?: unknown; nonce?: unknown } {
  if (typeof idToken !== 'string') return {};
  try {
    return JSON.parse(Buffer.from(idToken.split('.')[1] ?? '', 'base64url').toString('utf8')) as Record<string, unknown>;
  } catch {
    return {};
  }
}

export function createChatGpt(options: { fetch?: typeof fetch; now?: () => number } = {}) {
  const send: typeof fetch = options.fetch ?? ((input, init) => fetch(input, init));
  const now = options.now ?? Date.now;
  const pending = new Map<string, Pending>();
  const refreshing = new Map<string, Promise<string>>();

  async function tokenRequest(parameters: Record<string, string>): Promise<{ ok: boolean; body: Record<string, unknown> }> {
    const response = await send(TOKEN_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ ...parameters, resource: CHATGPT_API_URL }).toString(),
      signal: AbortSignal.timeout(20_000),
    });
    const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    return { ok: response.ok, body };
  }

  async function begin(userId: string): Promise<{ authorizationUrl: string }> {
    for (const [key, value] of pending) if (value.expiresAt <= now()) pending.delete(key);
    const previous = await readStored(userId);
    const state = randomBytes(32).toString('base64url');
    const nonce = randomBytes(32).toString('base64url');
    const verifier = randomBytes(48).toString('base64url');
    const redirectUri = chatGptRedirectUri();

    const url = new URL(AUTHORIZE_URL);
    url.search = new URLSearchParams({
      client_id: previous?.clientId ?? 'dynamic_agent_client',
      // El nombre solo se envía en el primer registro.
      ...(previous ? (previous.email ? { login_hint: previous.email } : {}) : { agent_name_hint: APP_NAME }),
      ext_agent_host_id: await hostId(),
      response_type: 'code',
      redirect_uri: redirectUri,
      scope: SCOPES,
      resource: CHATGPT_API_URL,
      state,
      nonce,
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      code_challenge_method: 'S256',
    }).toString();

    pending.set(state, { userId, verifier, nonce, redirectUri, clientId: previous?.clientId ?? null, expiresAt: now() + PENDING_TTL_MS });
    return { authorizationUrl: url.href };
  }

  async function finish(input: { state: string; code?: string; clientId?: string; error?: string }): Promise<void> {
    const request = pending.get(input.state);
    pending.delete(input.state);
    if (!request || request.expiresAt <= now()) {
      throw new AppError('VALIDATION_ERROR', 'La autorización venció. Vuelve a conectar desde la aplicación.');
    }
    // `access_denied` es que la persona canceló; otro motivo suele ser que OpenAI no habilitó el acceso.
    if (input.error && input.error !== 'access_denied') {
      throw new AppError(
        'VALIDATION_ERROR',
        'OpenAI no habilitó esta conexión para tu cuenta. Puede que tu acceso todavía esté en lista de espera. Mientras tanto, usa una API key en Ajustes.'
      );
    }
    if (input.error || !input.code) throw new AppError('VALIDATION_ERROR', 'No se completó la autorización con ChatGPT.');
    const clientId = input.clientId ?? request.clientId;
    if (!clientId) throw new AppError('EXTERNAL_SERVICE_ERROR', 'ChatGPT no identificó la aplicación. Inténtalo nuevamente.');

    const { ok, body } = await tokenRequest({
      grant_type: 'authorization_code',
      client_id: clientId,
      code: input.code,
      code_verifier: request.verifier,
      redirect_uri: request.redirectUri,
    });
    if (!ok || typeof body.access_token !== 'string' || typeof body.refresh_token !== 'string') {
      throw new AppError('EXTERNAL_SERVICE_ERROR', 'ChatGPT no entregó el acceso. Inténtalo nuevamente.');
    }
    if (typeof body.scope === 'string' && !body.scope.split(/\s+/).includes(PLAN_SCOPE)) {
      throw new AppError('VALIDATION_ERROR', 'Falta el permiso para usar tu plan de ChatGPT. Vuelve a conectar y acéptalo.');
    }
    const claims = claimsOf(body.id_token);
    if (claims.nonce !== undefined && claims.nonce !== request.nonce) {
      throw new AppError('VALIDATION_ERROR', 'La respuesta de ChatGPT no coincide con esta solicitud.');
    }
    await writeStored(request.userId, {
      clientId,
      accessToken: body.access_token,
      refreshToken: body.refresh_token,
      expiresAt: now() + Number(body.expires_in ?? 3600) * 1000,
      email: typeof claims.email === 'string' ? claims.email : null,
    });
  }

  async function refresh(userId: string): Promise<string> {
    const stored = await readStored(userId);
    if (!stored?.refreshToken) throw reconnect();
    if (stored.expiresAt - EXPIRY_MARGIN_MS > now()) return stored.accessToken;
    const { ok, body } = await tokenRequest({ grant_type: 'refresh_token', client_id: stored.clientId, refresh_token: stored.refreshToken });
    if (!ok || typeof body.access_token !== 'string') {
      if (body.error === 'invalid_grant') {
        // Se conserva el identificador de la aplicación para reconectar sin registrarla otra vez.
        await writeStored(userId, { ...stored, accessToken: '', refreshToken: '', expiresAt: 0 });
        throw reconnect();
      }
      throw new AppError('EXTERNAL_SERVICE_ERROR', 'No se pudo renovar el acceso a ChatGPT. Inténtalo nuevamente.', { retryable: true });
    }
    await writeStored(userId, {
      ...stored,
      accessToken: body.access_token,
      // El token de renovación rota: hay que guardar siempre el último.
      refreshToken: typeof body.refresh_token === 'string' ? body.refresh_token : stored.refreshToken,
      expiresAt: now() + Number(body.expires_in ?? 3600) * 1000,
    });
    return body.access_token;
  }

  /** Dos solicitudes a la vez comparten la renovación, para no invalidar el token que rota. */
  function accessToken(userId: string): Promise<string> {
    let current = refreshing.get(userId);
    if (!current) {
      current = refresh(userId).finally(() => refreshing.delete(userId));
      refreshing.set(userId, current);
    }
    return current;
  }

  async function status(userId: string): Promise<{ connected: boolean; email: string | null }> {
    const stored = await readStored(userId);
    return { connected: !!stored?.refreshToken, email: stored?.email ?? null };
  }

  async function models(userId: string): Promise<Array<{ id: string; name: string }>> {
    const response = await send(`${CHATGPT_API_URL}/models`, {
      headers: { authorization: `Bearer ${await accessToken(userId)}` },
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) throw new AppError('EXTERNAL_SERVICE_ERROR', 'ChatGPT no entregó la lista de modelos. Inténtalo nuevamente.');
    const body = (await response.json().catch(() => ({}))) as { data?: unknown; models?: unknown };
    const list = (Array.isArray(body.data) ? body.data : Array.isArray(body.models) ? body.models : []) as Array<Record<string, unknown>>;
    return list.flatMap((model) => {
      const id = typeof model.id === 'string' ? model.id : typeof model.slug === 'string' ? model.slug : '';
      if (!id || (model.visibility !== undefined && model.visibility !== 'list')) return [];
      return [{ id, name: typeof model.display_name === 'string' ? model.display_name : id }];
    });
  }

  /** Revoca en OpenAI si es posible y borra siempre el acceso guardado. */
  async function disconnect(userId: string): Promise<void> {
    const stored = await readStored(userId).catch(() => null);
    if (stored?.refreshToken) {
      try {
        const discovery = (await (await send(DISCOVERY_URL, { signal: AbortSignal.timeout(10_000) })).json()) as { revocation_endpoint?: unknown };
        const endpoint = new URL(String(discovery.revocation_endpoint));
        if (endpoint.protocol === 'https:' && endpoint.hostname === 'auth.openai.com') {
          await send(endpoint, {
            method: 'POST',
            headers: { 'content-type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({ token: stored.refreshToken, token_type_hint: 'refresh_token', client_id: stored.clientId }).toString(),
            signal: AbortSignal.timeout(10_000),
          });
        }
      } catch {
        // Sin red no se puede revocar; el borrado local se hace igualmente.
      }
    }
    await rm(fileFor(userId), { force: true });
  }

  return { begin, finish, accessToken, status, models, disconnect };
}

export const chatGpt = createChatGpt();
