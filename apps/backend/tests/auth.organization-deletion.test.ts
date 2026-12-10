/**
 * src/auth/organization-deletion.ts — pedido explícito: "el eliminar,
 * también, solo que con la condición de que se elimine todo lo relacionado
 * y un plazo máximo de 90 días; solo se elimina al instante si fue creada
 * por casualidad y no tiene nada". Mirrorea el patrón de retención de
 * apps/backend/tests/auth.unverified-account-cleanup.test.ts.
 */
import { describe, it, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { db } from '../src/db/client.js';
import { gtmProperties, member, organization, organizationDeletionRequests, session, user } from '../src/db/schema.js';
import {
  ORGANIZATION_DELETION_GRACE_DAYS,
  cancelOrganizationDeletion,
  cleanupExpiredOrganizationDeletions,
  deleteEmptyOrganization,
  getOrganizationDeletionStatus,
  requestOrganizationDeletion,
} from '../src/auth/organization-deletion.js';

async function seedUser(email = `org-deletion-${randomUUID()}@ejemplo.com`): Promise<{ id: string; email: string }> {
  const id = randomUUID();
  await db
    .insert(user)
    .values({ id, name: 'Test', email, emailVerified: true, createdAt: new Date(), updatedAt: new Date() });
  return { id, email };
}

async function seedOrg(name: string): Promise<string> {
  const id = `org-${randomUUID()}`;
  await db.insert(organization).values({ id, name, slug: id, createdAt: new Date() });
  return id;
}

async function addMember(
  organizationId: string,
  userId: string,
  role: 'owner' | 'admin' | 'member' = 'owner'
): Promise<void> {
  await db.insert(member).values({ id: `member-${randomUUID()}`, organizationId, userId, role, createdAt: new Date() });
}

async function addSession(userId: string, activeOrganizationId: string | null = null): Promise<string> {
  const id = `sess-${randomUUID()}`;
  await db.insert(session).values({
    id,
    token: `tok-${randomUUID()}`,
    userId,
    expiresAt: new Date(Date.now() + 60_000),
    createdAt: new Date(),
    updatedAt: new Date(),
    activeOrganizationId,
  });
  return id;
}

// accountId/containerId derivados del alias (no fijos): gtm_properties_active_location_uidx
// (control de duplicados, db/schema.ts) exige a lo sumo una propiedad ACTIVA
// por contenedor real.
async function addProperty(alias: string, organizationId: string): Promise<void> {
  await db
    .insert(gtmProperties)
    .values({ alias, accountId: `acc-${alias}`, containerId: `c-${alias}`, credentialsRef: 'default', organizationId });
}

describe('requestOrganizationDeletion', () => {
  it('organización sin propiedades: se borra al instante y limpia la sesión activa de OTRO miembro', async () => {
    const { id: ownerId } = await seedUser();
    const { id: otherMemberId } = await seedUser();
    const orgId = await seedOrg('Org vacía, creada por casualidad');
    await addMember(orgId, ownerId, 'owner');
    await addMember(orgId, otherMemberId, 'member');
    await addSession(otherMemberId, orgId);

    const result = await requestOrganizationDeletion(orgId, ownerId);

    expect(result).toEqual({ deleted: true });
    expect((await db.select().from(organization).where(eq(organization.id, orgId))).length).toBe(0);
    const [otherMemberSession] = await db.select().from(session).where(eq(session.userId, otherMemberId));
    expect(otherMemberSession!.activeOrganizationId).toBeNull();
  });

  it('organización con propiedades: NO se borra, las desconecta ahora y anota el pedido', async () => {
    const { id: ownerId } = await seedUser();
    const orgId = await seedOrg('Org con propiedades');
    await addMember(orgId, ownerId, 'owner');
    await addProperty('prop-con-datos', orgId);

    const result = await requestOrganizationDeletion(orgId, ownerId);

    expect(result.deleted).toBe(false);
    if (result.deleted) throw new Error('unreachable');
    expect(result.disconnected).toEqual(['prop-con-datos']);
    expect(result.daysUntilDeletion).toBe(ORGANIZATION_DELETION_GRACE_DAYS);

    expect((await db.select().from(organization).where(eq(organization.id, orgId))).length).toBe(1);
    const [property] = await db.select().from(gtmProperties).where(eq(gtmProperties.alias, 'prop-con-datos'));
    expect(property!.disconnectedAt).not.toBeNull();
    const [request] = await db
      .select()
      .from(organizationDeletionRequests)
      .where(eq(organizationDeletionRequests.organizationId, orgId));
    expect(request).toBeDefined();
    expect(request!.requestedBy).toBe(ownerId);
  });

  it('pedirlo de nuevo reinicia el plazo en vez de fallar contra la clave primaria', async () => {
    const { id: ownerId } = await seedUser();
    const orgId = await seedOrg('Org que pide de nuevo');
    await addMember(orgId, ownerId, 'owner');
    await addProperty('prop-otra-vez', orgId);

    await requestOrganizationDeletion(orgId, ownerId);
    const [firstRequest] = await db
      .select()
      .from(organizationDeletionRequests)
      .where(eq(organizationDeletionRequests.organizationId, orgId));

    await new Promise((resolve) => setTimeout(resolve, 5));
    await requestOrganizationDeletion(orgId, ownerId);
    const [secondRequest] = await db
      .select()
      .from(organizationDeletionRequests)
      .where(eq(organizationDeletionRequests.organizationId, orgId));

    expect(secondRequest!.requestedAt.getTime()).toBeGreaterThan(firstRequest!.requestedAt.getTime());
  });
});

describe('cancelOrganizationDeletion', () => {
  it('borra el pedido — la organización y sus propiedades (ya desconectadas) siguen como estaban', async () => {
    const { id: ownerId } = await seedUser();
    const orgId = await seedOrg('Org que se arrepiente');
    await addMember(orgId, ownerId, 'owner');
    await addProperty('prop-cancelada', orgId);
    await requestOrganizationDeletion(orgId, ownerId);

    await cancelOrganizationDeletion(orgId);

    expect(
      (
        await db
          .select()
          .from(organizationDeletionRequests)
          .where(eq(organizationDeletionRequests.organizationId, orgId))
      ).length
    ).toBe(0);
    expect((await db.select().from(organization).where(eq(organization.id, orgId))).length).toBe(1);
    const [property] = await db.select().from(gtmProperties).where(eq(gtmProperties.alias, 'prop-cancelada'));
    expect(property!.disconnectedAt).not.toBeNull(); // sigue desconectada — reconexión manual, no automática
  });
});

describe('getOrganizationDeletionStatus', () => {
  it('sin pedido, pendingDeletion en false y el conteo real de propiedades', async () => {
    const orgId = await seedOrg('Org sin pedido');
    await addProperty('prop-status-1', orgId);
    await addProperty('prop-status-2', orgId);

    await expect(getOrganizationDeletionStatus(orgId)).resolves.toEqual({
      pendingDeletion: false,
      requestedAt: null,
      daysUntilDeletion: null,
      propertyCount: 2,
    });
  });

  it('con pedido, calcula los días restantes hasta el plazo', async () => {
    const { id: ownerId } = await seedUser();
    const orgId = await seedOrg('Org con pedido en curso');
    await addMember(orgId, ownerId, 'owner');
    await addProperty('prop-status-3', orgId);
    const now = new Date('2026-06-01T00:00:00Z');
    await db
      .insert(organizationDeletionRequests)
      .values({
        organizationId: orgId,
        requestedAt: new Date(now.getTime() - 3 * 24 * 60 * 60 * 1000),
        requestedBy: ownerId,
      });

    const status = await getOrganizationDeletionStatus(orgId, now);

    expect(status.pendingDeletion).toBe(true);
    expect(status.daysUntilDeletion).toBe(ORGANIZATION_DELETION_GRACE_DAYS - 3);
  });
});

describe('cleanupExpiredOrganizationDeletions', () => {
  it(`borra una organización con el plazo vencido hace más de ${ORGANIZATION_DELETION_GRACE_DAYS} días y ya sin propiedades`, async () => {
    const { id: ownerId } = await seedUser();
    const orgId = await seedOrg('Org que vence');
    await addMember(orgId, ownerId, 'owner');
    const now = new Date('2026-06-01T00:00:00Z');
    const vencido = new Date(now.getTime() - (ORGANIZATION_DELETION_GRACE_DAYS + 1) * 24 * 60 * 60 * 1000);
    await db
      .insert(organizationDeletionRequests)
      .values({ organizationId: orgId, requestedAt: vencido, requestedBy: ownerId });

    const deleted = await cleanupExpiredOrganizationDeletions(now);

    expect(deleted).toContain(orgId);
    expect((await db.select().from(organization).where(eq(organization.id, orgId))).length).toBe(0);
  });

  it('fail-closed: plazo vencido pero apareció una propiedad nueva — no la fuerza, la deja para mañana', async () => {
    const { id: ownerId } = await seedUser();
    const orgId = await seedOrg('Org que revivió');
    await addMember(orgId, ownerId, 'owner');
    const now = new Date('2026-06-01T00:00:00Z');
    const vencido = new Date(now.getTime() - (ORGANIZATION_DELETION_GRACE_DAYS + 1) * 24 * 60 * 60 * 1000);
    await db
      .insert(organizationDeletionRequests)
      .values({ organizationId: orgId, requestedAt: vencido, requestedBy: ownerId });
    await addProperty('prop-nueva-despues-del-pedido', orgId);

    const deleted = await cleanupExpiredOrganizationDeletions(now);

    expect(deleted).not.toContain(orgId);
    expect((await db.select().from(organization).where(eq(organization.id, orgId))).length).toBe(1);
  });

  it('no toca organizaciones cuyo plazo todavía no venció', async () => {
    const { id: ownerId } = await seedUser();
    const orgId = await seedOrg('Org reciente');
    await addMember(orgId, ownerId, 'owner');
    const now = new Date('2026-06-01T00:00:00Z');
    await db
      .insert(organizationDeletionRequests)
      .values({
        organizationId: orgId,
        requestedAt: new Date(now.getTime() - 3 * 24 * 60 * 60 * 1000),
        requestedBy: ownerId,
      });

    const deleted = await cleanupExpiredOrganizationDeletions(now);

    expect(deleted).not.toContain(orgId);
    expect((await db.select().from(organization).where(eq(organization.id, orgId))).length).toBe(1);
  });
});

describe('deleteEmptyOrganization', () => {
  it('rechaza borrar una organización que todavía tiene propiedades (fail-closed)', async () => {
    const orgId = await seedOrg('Org con datos, no se puede borrar así');
    await addProperty('prop-no-se-puede-borrar', orgId);

    await expect(deleteEmptyOrganization(orgId)).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    expect((await db.select().from(organization).where(eq(organization.id, orgId))).length).toBe(1);
  });

  it('borrar el usuario que pidió la eliminación deja requestedBy en null sin tocar el plazo (ON DELETE SET NULL)', async () => {
    const { id: ownerId } = await seedUser();
    const orgId = await seedOrg('Org cuyo solicitante se borra');
    await addMember(orgId, ownerId, 'owner');
    await addProperty('prop-solicitante-borrado', orgId);
    await requestOrganizationDeletion(orgId, ownerId);

    await db.delete(user).where(eq(user.id, ownerId));

    const [request] = await db
      .select()
      .from(organizationDeletionRequests)
      .where(eq(organizationDeletionRequests.organizationId, orgId));
    expect(request).toBeDefined();
    expect(request!.requestedBy).toBeNull();
  });
});
