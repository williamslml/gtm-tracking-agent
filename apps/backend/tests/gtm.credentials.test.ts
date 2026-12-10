/**
 * src/gtm/credentials.ts — quién credencial usa el agente (siempre las
 * Service Accounts compartidas, ver el comentario de cabecera del archivo
 * sobre por qué el viejo modelo de OAuth por-propiedad se sacó) y con qué
 * cuenta de Google del propio usuario se le otorgó acceso a esas Service
 * Accounts sobre una cuenta de GTM real.
 */
import { describe, it, expect, beforeAll, vi } from 'vitest';
import { db } from '../src/db/client.js';
import { account, user } from '../src/db/schema.js';
import {
  findMostRecentAccountForProvider,
  findMostRecentGtmAdminAccount,
  ORG_ADMIN_PROVIDER_ID,
  resolveAgentCredential,
  resolveCredentialForAccountRow,
  resolvePublishCredential,
} from '../src/gtm/credentials.js';

const getAccessToken = vi.fn();
vi.mock('../src/auth/auth.js', () => ({
  auth: { api: { getAccessToken: (...args: unknown[]) => getAccessToken(...args) } },
}));

beforeAll(async () => {
  await db.insert(user).values({ id: 'cred-test-user', name: 'Alguien', email: 'cred-test-user@ejemplo.com' });
  await db
    .insert(account)
    .values({ id: 'cred-test-account', accountId: 'google-sub-2', providerId: 'google', userId: 'cred-test-user' });
});

describe('resolveAgentCredential / resolvePublishCredential', () => {
  it('siempre resuelven a { source: "service_account" }, sin tocar auth.api.getAccessToken ni la base', async () => {
    await expect(resolveAgentCredential('cualquier-alias')).resolves.toEqual({ source: 'service_account' });
    await expect(resolvePublishCredential('cualquier-alias')).resolves.toEqual({ source: 'service_account' });
    expect(getAccessToken).not.toHaveBeenCalled();
  });
});

describe('findMostRecentGtmAdminAccount', () => {
  it('mira los dos providers (dedicado y heredado) y devuelve el más reciente', async () => {
    const userId = 'cred-test-user-org-admin';
    await db.insert(user).values({ id: userId, name: 'Org admin', email: 'org-admin@ejemplo.com' });
    await db
      .insert(account)
      .values({
        id: 'cred-test-account-google-legacy',
        accountId: 'google-sub-legacy',
        providerId: 'google',
        userId,
        updatedAt: new Date('2026-01-01'),
      });
    await db
      .insert(account)
      .values({
        id: 'cred-test-account-org-admin',
        accountId: 'google-sub-org-admin',
        providerId: ORG_ADMIN_PROVIDER_ID,
        userId,
        updatedAt: new Date('2026-06-01'),
      });

    const result = await findMostRecentGtmAdminAccount(userId);

    expect(result?.id).toBe('cred-test-account-org-admin');
  });

  it('sin ninguna cuenta de ninguno de los 2 providers, devuelve null', async () => {
    const result = await findMostRecentGtmAdminAccount('cred-test-user-sin-org-admin');
    expect(result).toBeNull();
  });
});

describe('findMostRecentAccountForProvider', () => {
  it('con 2 cuentas "google" para el mismo usuario, devuelve la más reciente (updatedAt), nunca la primera que encuentre SQLite', async () => {
    const userId = 'cred-test-user-multi-google';
    await db.insert(user).values({ id: userId, name: 'Multi Google', email: 'multi-google@ejemplo.com' });
    await db.insert(account).values({
      id: 'cred-test-account-vieja',
      accountId: 'google-sub-vieja',
      providerId: 'google',
      userId,
      updatedAt: new Date('2026-01-01'),
    });
    await db.insert(account).values({
      id: 'cred-test-account-nueva',
      accountId: 'google-sub-nueva',
      providerId: 'google',
      userId,
      updatedAt: new Date('2026-06-01'),
    });

    const result = await findMostRecentAccountForProvider(userId, 'google');

    expect(result?.id).toBe('cred-test-account-nueva');
  });

  it('devuelve null si el usuario no tiene ninguna cuenta de ese provider', async () => {
    const result = await findMostRecentAccountForProvider('cred-test-user-sin-google', 'google');
    expect(result).toBeNull();
  });
});

describe('resolveCredentialForAccountRow', () => {
  it('pide el access token para el accountId EXACTO que se le pasa, no "la cuenta más reciente" del usuario', async () => {
    getAccessToken.mockResolvedValueOnce({ accessToken: 'token-de-la-cuenta-vieja' });

    const credential = await resolveCredentialForAccountRow({ id: 'cred-test-account', userId: 'cred-test-user' });

    expect(credential).toEqual({
      source: 'oauth',
      accessToken: 'token-de-la-cuenta-vieja',
      accountId: 'cred-test-account',
    });
    expect(getAccessToken).toHaveBeenCalledWith({ body: { accountId: 'cred-test-account', userId: 'cred-test-user' } });
  });

  it('sin access token vigente, cae a service_account en vez de lanzar — usado en revocación mejor-esfuerzo, nunca debe bloquear', async () => {
    getAccessToken.mockResolvedValueOnce({ accessToken: undefined });

    const credential = await resolveCredentialForAccountRow({ id: 'cred-test-account', userId: 'cred-test-user' });

    expect(credential).toEqual({ source: 'service_account' });
  });
});
