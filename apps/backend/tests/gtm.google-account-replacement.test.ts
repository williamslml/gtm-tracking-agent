/**
 * "Una sola cuenta general de Google por usuario, nunca dos" (src/gtm/google-account-replacement.ts)
 * — pedido explícito del usuario. Prueba `handleGoogleAccountReplaced`
 * directamente (lo que corre `databaseHooks.account.create.after` en
 * auth.ts) en vez de un `linkSocial` real de punta a punta, que exigiría
 * red real contra Google.
 */
import { describe, it, expect, vi, beforeAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { db } from '../src/db/client.js';
import {
  account,
  gtmProperties,
  organization,
  organizationGoogleConnections,
  session,
  user,
} from '../src/db/schema.js';
import {
  handleGoogleAccountReplaced,
  revokeAndDisconnectPropertiesForAccount,
} from '../src/gtm/google-account-replacement.js';

const getAccessToken = vi.fn();
vi.mock('../src/auth/auth.js', async () => {
  const actual = await vi.importActual<typeof import('../src/auth/auth.js')>('../src/auth/auth.js');
  return {
    ...actual,
    auth: {
      ...actual.auth,
      api: { ...actual.auth.api, getAccessToken: (...args: unknown[]) => getAccessToken(...args) },
    },
  };
});

const userPermissionsList = vi.fn(async () => ({ data: { userPermission: [] } }));
const userPermissionsUpdate = vi.fn(async () => ({ data: {} }));
const userPermissionsDelete = vi.fn(async () => ({ data: {} }));
vi.mock('googleapis', () => ({
  google: {
    auth: {
      OAuth2: vi.fn(function () {
        return { setCredentials: vi.fn() };
      }),
    },
    tagmanager: vi.fn(() => ({
      accounts: {
        user_permissions: {
          list: userPermissionsList,
          update: userPermissionsUpdate,
          delete: userPermissionsDelete,
          create: vi.fn(),
        },
      },
    })),
  },
}));

const ORG_ID = 'org-replacement-test';

beforeAll(async () => {
  await db.insert(organization).values({ id: ORG_ID, name: 'Org replacement', slug: ORG_ID, createdAt: new Date() });
});

async function seedUser(email: string): Promise<string> {
  const id = randomUUID();
  await db
    .insert(user)
    .values({ id, name: 'Test', email, emailVerified: false, createdAt: new Date(), updatedAt: new Date() });
  return id;
}

async function seedGoogleAccount(id: string, userId: string, updatedAt: Date): Promise<void> {
  await db
    .insert(account)
    .values({ id, accountId: `sub-${id}`, providerId: 'google', userId, createdAt: updatedAt, updatedAt });
}

async function seedProperty(
  alias: string,
  grantedViaAccountId: string | null,
  organizationId: string = ORG_ID
): Promise<void> {
  await db.insert(gtmProperties).values({
    alias,
    accountId: `gtm-acc-${alias}`,
    containerId: `cont-${alias}`,
    credentialsRef: 'default',
    organizationId,
    grantedViaAccountId,
  });
}

async function seedSession(userId: string, activeOrganizationId: string | null, updatedAt: Date): Promise<void> {
  await db.insert(session).values({
    id: `sess-${randomUUID()}`,
    token: `tok-${randomUUID()}`,
    userId,
    expiresAt: new Date(Date.now() + 60_000),
    createdAt: updatedAt,
    updatedAt,
    activeOrganizationId,
  });
}

beforeAll(() => {
  getAccessToken.mockResolvedValue({ accessToken: 'fake-old-account-token' });
});

describe('handleGoogleAccountReplaced', () => {
  it('con providerId distinto de "google", no hace nada', async () => {
    const userId = await seedUser(`otro-provider-${randomUUID()}@ejemplo.com`);
    await expect(
      handleGoogleAccountReplaced({ id: 'acc-x', userId, providerId: 'credential' })
    ).resolves.toBeUndefined();
  });

  it('primera vez que el usuario conecta Google (sin cuenta vieja), no hace nada', async () => {
    const userId = await seedUser(`primera-vez-${randomUUID()}@ejemplo.com`);
    const newAccountId = `nueva-${randomUUID()}`;
    await seedGoogleAccount(newAccountId, userId, new Date());

    await expect(
      handleGoogleAccountReplaced({ id: newAccountId, userId, providerId: 'google' })
    ).resolves.toBeUndefined();

    const rows = await db.select().from(account).where(eq(account.userId, userId));
    expect(rows).toHaveLength(1);
  });

  // Timeout explícito más largo que el default (5000ms): entre el seed real a
  // sqlite (varias tablas), la construcción de la instancia real de Better
  // Auth (auth.js NO está mockeado acá, solo getAccessToken lo está — ver
  // vi.mock arriba) y las 2 llamadas mockeadas a GTM, corriendo en paralelo
  // con el resto de la suite el tiempo real varía bastante (gap real
  // encontrado: 5000ms era demasiado ajustado bajo carga, no un hang — la
  // duración real de este test específico osciló entre ~1.1s en aislado y
  // ~9s con la suite completa corriendo en paralelo).
  it('con una cuenta vieja distinta, la borra y revoca el acceso de las propiedades que dependían de ella', async () => {
    const userId = await seedUser(`reemplazo-${randomUUID()}@ejemplo.com`);
    const oldAccountId = `vieja-${randomUUID()}`;
    const newAccountId = `nueva-${randomUUID()}`;
    await seedGoogleAccount(oldAccountId, userId, new Date('2026-01-01'));
    await seedGoogleAccount(newAccountId, userId, new Date('2026-06-01'));
    const alias = `sitio-dependiente-${randomUUID()}`;
    await seedProperty(alias, oldAccountId);

    await handleGoogleAccountReplaced({ id: newAccountId, userId, providerId: 'google' });

    const [oldRow] = await db.select().from(account).where(eq(account.id, oldAccountId));
    expect(oldRow).toBeUndefined();

    const [propertyRow] = await db.select().from(gtmProperties).where(eq(gtmProperties.alias, alias));
    expect(propertyRow!.disconnectedAt).not.toBeNull();
    expect(userPermissionsList).toHaveBeenCalled();
  }, 20000);

  it('nunca toca una propiedad ya desconectada (idempotente, no la vuelve a "tocar" en GTM)', async () => {
    const userId = await seedUser(`ya-desconectada-${randomUUID()}@ejemplo.com`);
    const oldAccountId = `vieja-${randomUUID()}`;
    const newAccountId = `nueva-${randomUUID()}`;
    await seedGoogleAccount(oldAccountId, userId, new Date('2026-01-01'));
    await seedGoogleAccount(newAccountId, userId, new Date('2026-06-01'));
    const alias = `sitio-ya-desconectado-${randomUUID()}`;
    await db.insert(gtmProperties).values({
      alias,
      accountId: 'gtm-acc-1',
      containerId: 'cont-1',
      credentialsRef: 'default',
      organizationId: ORG_ID,
      grantedViaAccountId: oldAccountId,
      disconnectedAt: new Date(),
    });
    userPermissionsList.mockClear();

    await handleGoogleAccountReplaced({ id: newAccountId, userId, providerId: 'google' });

    expect(userPermissionsList).not.toHaveBeenCalled();
    const [oldRow] = await db.select().from(account).where(eq(account.id, oldAccountId));
    expect(oldRow).toBeUndefined(); // la cuenta vieja se borra igual, ya no depende de que haya propiedades
  });

  it('si no se puede obtener un token vigente de la cuenta vieja, igual la borra y desconecta la propiedad (mejor esfuerzo)', async () => {
    const userId = await seedUser(`token-roto-${randomUUID()}@ejemplo.com`);
    const oldAccountId = `vieja-${randomUUID()}`;
    const newAccountId = `nueva-${randomUUID()}`;
    await seedGoogleAccount(oldAccountId, userId, new Date('2026-01-01'));
    await seedGoogleAccount(newAccountId, userId, new Date('2026-06-01'));
    const alias = `sitio-token-roto-${randomUUID()}`;
    await seedProperty(alias, oldAccountId);
    getAccessToken.mockResolvedValueOnce({ accessToken: undefined });

    await expect(
      handleGoogleAccountReplaced({ id: newAccountId, userId, providerId: 'google' })
    ).resolves.toBeUndefined();

    const [propertyRow] = await db.select().from(gtmProperties).where(eq(gtmProperties.alias, alias));
    expect(propertyRow!.disconnectedAt).not.toBeNull();
    const [oldRow] = await db.select().from(account).where(eq(account.id, oldAccountId));
    expect(oldRow).toBeUndefined();
  });

  it('acotado a la organización activa de la sesión más reciente: solo desconecta/revoca esa organización, las demás quedan conectadas', async () => {
    const orgAjenaId = `org-ajena-${randomUUID()}`;
    await db
      .insert(organization)
      .values({ id: orgAjenaId, name: 'Org ajena', slug: orgAjenaId, createdAt: new Date() });

    const userId = await seedUser(`multi-org-${randomUUID()}@ejemplo.com`);
    const oldAccountId = `vieja-${randomUUID()}`;
    const newAccountId = `nueva-${randomUUID()}`;
    await seedGoogleAccount(oldAccountId, userId, new Date('2026-01-01'));
    await seedGoogleAccount(newAccountId, userId, new Date('2026-06-01'));
    await seedSession(userId, ORG_ID, new Date('2026-06-01'));

    const aliasOrgActiva = `sitio-org-activa-${randomUUID()}`;
    const aliasOrgAjena = `sitio-org-ajena-${randomUUID()}`;
    await seedProperty(aliasOrgActiva, oldAccountId, ORG_ID);
    await seedProperty(aliasOrgAjena, oldAccountId, orgAjenaId);

    await handleGoogleAccountReplaced({ id: newAccountId, userId, providerId: 'google' });

    const [propOrgActiva] = await db.select().from(gtmProperties).where(eq(gtmProperties.alias, aliasOrgActiva));
    expect(propOrgActiva!.disconnectedAt).not.toBeNull();
    expect(propOrgActiva!.grantedViaAccountId).toBeNull();

    const [propOrgAjena] = await db.select().from(gtmProperties).where(eq(gtmProperties.alias, aliasOrgAjena));
    expect(propOrgAjena!.disconnectedAt).toBeNull(); // sigue conectada — no era la organización activa
    expect(propOrgAjena!.grantedViaAccountId).toBeNull(); // pero sí soltó la referencia (obligatorio, la cuenta vieja se borró)

    const [oldRow] = await db.select().from(account).where(eq(account.id, oldAccountId));
    expect(oldRow).toBeUndefined();
  }, 20000);

  it('conexión de organización por-organización (heredada): si la cuenta vieja es la conexión de Google de una organización, esa organización se revoca/desconecta también, aunque no sea la organización activa de la sesión', async () => {
    const userId = await seedUser(`org-connection-${randomUUID()}@ejemplo.com`);
    const oldAccountId = `vieja-${randomUUID()}`;
    const newAccountId = `nueva-${randomUUID()}`;
    await seedGoogleAccount(oldAccountId, userId, new Date('2026-01-01'));
    await seedGoogleAccount(newAccountId, userId, new Date('2026-06-01'));

    const orgConectadaId = `org-conectada-${randomUUID()}`;
    await db
      .insert(organization)
      .values({ id: orgConectadaId, name: 'Org con conexión heredada', slug: orgConectadaId, createdAt: new Date() });
    await db.insert(organizationGoogleConnections).values({
      organizationId: orgConectadaId,
      accountId: oldAccountId,
      googleAccountId: 'sub-heredado',
      connectedByUserId: userId,
      connectedAt: new Date(),
    });
    const alias = `sitio-org-conectada-${randomUUID()}`;
    // Sin `grantedViaAccountId` a propósito: esta propiedad depende de la
    // conexión de la ORGANIZACIÓN, no de `gtm_properties.granted_via_account_id`
    // (que puede estar vacío en instalaciones reales, ver el backfill).
    await db
      .insert(gtmProperties)
      .values({
        alias,
        accountId: 'gtm-acc-org-conectada',
        containerId: 'cont-org-conectada',
        credentialsRef: 'default',
        organizationId: orgConectadaId,
      });

    await handleGoogleAccountReplaced({ id: newAccountId, userId, providerId: 'google' });

    const [property] = await db.select().from(gtmProperties).where(eq(gtmProperties.alias, alias));
    expect(property!.disconnectedAt).not.toBeNull();
    // La fila de conexión cascadeó sola al borrarse la cuenta vieja (ON DELETE CASCADE).
    expect(
      (
        await db
          .select()
          .from(organizationGoogleConnections)
          .where(eq(organizationGoogleConnections.organizationId, orgConectadaId))
      ).length
    ).toBe(0);
  }, 20000);
});

describe('revokeAndDisconnectPropertiesForAccount — sin organizationId (usado por el borrado de usuario)', () => {
  it('sin organizationId, el alcance sigue siendo TODAS las organizaciones del usuario', async () => {
    const orgAjenaId = `org-ajena-sin-scope-${randomUUID()}`;
    await db
      .insert(organization)
      .values({ id: orgAjenaId, name: 'Org ajena sin scope', slug: orgAjenaId, createdAt: new Date() });

    const userId = await seedUser(`sin-scope-${randomUUID()}@ejemplo.com`);
    const oldAccountId = `vieja-${randomUUID()}`;
    await seedGoogleAccount(oldAccountId, userId, new Date('2026-01-01'));

    const alias1 = `sitio-sin-scope-1-${randomUUID()}`;
    const alias2 = `sitio-sin-scope-2-${randomUUID()}`;
    await seedProperty(alias1, oldAccountId, ORG_ID);
    await seedProperty(alias2, oldAccountId, orgAjenaId);

    await revokeAndDisconnectPropertiesForAccount(oldAccountId, userId);

    const [prop1] = await db.select().from(gtmProperties).where(eq(gtmProperties.alias, alias1));
    const [prop2] = await db.select().from(gtmProperties).where(eq(gtmProperties.alias, alias2));
    expect(prop1!.disconnectedAt).not.toBeNull();
    expect(prop2!.disconnectedAt).not.toBeNull();
  }, 20000);
});
