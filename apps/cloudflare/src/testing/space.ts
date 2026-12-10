/**
 * Espacio de prueba: el Worker real sobre un D1 en SQLite, usado por equipos que
 * firman con los mismos módulos del proceso principal de escritorio.
 */
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import app from '../index.js';
import { createTestD1 } from './d1.js';

const load = createRequire(import.meta.url);
const { createSpaceProofKeys } = load('../../../desktop/src/space-proof-keys.cjs');
const { createSpaceClient } = load('../../../desktop/src/space-client.cjs');
const { createSpaceDirectory } = load('../../../desktop/src/space-directory.cjs');
const { createSpaceService } = load('../../../desktop/src/space-service.cjs');

export const ORIGIN = 'https://gtm-agent-test.team.workers.dev';
export const SETUP_SECRET = 'S'.repeat(43);
export const PASSWORD_PEPPER = 'P'.repeat(43);

/** Clave de espacio de prueba (en la app real la deriva el escritorio de la contraseña). */
export const keyFor = (label: string) => createHash('sha256').update(`key:${label}`).digest('base64url');
export const OWNER_KEY = keyFor('organiza@example.com');

export type Result = { ok: boolean; status: number; error?: string; data?: any };
export type Method = 'GET' | 'POST' | 'PUT' | 'DELETE';

const safeStorage = {
  isEncryptionAvailable: () => true,
  encryptString: (value: string) => Buffer.from(value, 'utf8'),
  decryptString: (value: Buffer) => value.toString('utf8'),
};

export function createTestSpace(options: { schemaUpTo?: number } = {}) {
  const database = createTestD1({ upTo: options.schemaUpTo });
  const env: { DB: D1Database; SETUP_SECRET?: string; PASSWORD_PEPPER?: string } = { DB: database.db, SETUP_SECRET, PASSWORD_PEPPER };
  const folders: string[] = [];
  const sent: Array<{ clone: () => unknown }> = [];

  // Los tipos de `Request` del runtime de Workers difieren entre construcciones.
  const send = async (request: unknown) => app.fetch(request as Parameters<typeof app.fetch>[0], env);
  const fetchImpl = async (url: string, init: RequestInit) => {
    const request = new Request(url, init);
    sent.push(request.clone());
    return send(request);
  };

  function device(uid: string) {
    const dataDirectory = mkdtempSync(join(tmpdir(), 'gtm-agent-device-'));
    folders.push(dataDirectory);
    const proofKeys = createSpaceProofKeys({ dataDirectory, safeStorage });
    const client = createSpaceClient({ proofKeys, fetchImpl });
    const directory = createSpaceDirectory({ dataDirectory });
    const service = createSpaceService({ proofKeys, directory, client });
    const id: string = proofKeys.ensureKey(uid, ORIGIN);
    const request = (method: Method, path: string, body: unknown = null): Promise<Result> =>
      client.request({ accountId: uid, origin: ORIGIN, method, path, body });
    return { uid, id, dataDirectory, proofKeys, client, directory, service, request };
  }

  type Device = ReturnType<typeof device>;

  const bootstrap = (owner: Device, overrides: Record<string, unknown> = {}) => owner.request('POST', '/v1/bootstrap', {
    setupSecret: SETUP_SECRET, name: 'Equipo', email: 'organiza@example.com', displayName: 'Organizadora', key: OWNER_KEY,
    ...overrides,
  });

  async function owner() {
    const created = device('uid-owner');
    const result = await bootstrap(created);
    if (!result.ok) throw new Error(`alta fallida: ${result.error}`);
    return Object.assign(created, { memberId: result.data.member.id as string });
  }

  const invite = async (from: Device, email: string) => {
    const result = await from.request('POST', '/v1/invitations', { email });
    if (!result.ok) throw new Error(`invitación fallida: ${result.error}`);
    return result.data as { id: string; token: string; email: string; existingMember: boolean };
  };

  const accept = (guest: Device, token: string, key = keyFor(guest.uid)) =>
    guest.request('POST', '/v1/invitations/accept', { token, key });

  async function member(from: Device, email = 'integrante@example.com') {
    const guest = device(`uid-${email}`);
    const key = keyFor(email);
    const result = await accept(guest, (await invite(from, email)).token, key);
    if (!result.ok) throw new Error(`alta fallida: ${result.error}`);
    return Object.assign(guest, { memberId: result.data.member.id as string, email, key });
  }

  const login = (from: Device, email: string, key: string) => from.request('POST', '/v1/auth/login', { email, key });

  return {
    database, env, sent, send, device, bootstrap, owner, invite, accept, member, login,
    invitationLink: (token: string) => `gtm-tracking-agent://invite?space=${encodeURIComponent(ORIGIN)}&token=${token}`,
    close() {
      database.close();
      for (const folder of folders) rmSync(folder, { recursive: true, force: true });
    },
  };
}

export type TestSpace = ReturnType<typeof createTestSpace>;
