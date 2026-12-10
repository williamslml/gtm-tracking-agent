/**
 * Gap encontrado en la auditoría del plan de multitenancy — ver
 * src/auth/property-access-cleanup.ts para el detalle de por qué hacía
 * falta (Better Auth no sabe que existe property_access).
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { eq } from 'drizzle-orm';
import { db } from '../src/db/client.js';
import { gtmProperties, member, organization, propertyAccess, user } from '../src/db/schema.js';
import { grantPropertyAccess } from '../src/access/property-access.js';
import {
  detachPropertiesOnOrganizationDeleted,
  revokeAccessAfterLeave,
  revokeAccessOnMemberRemoved,
} from '../src/auth/property-access-cleanup.js';

beforeAll(async () => {
  await db.insert(organization).values([
    { id: 'org-cleanup-a', name: 'Org A', slug: 'org-cleanup-a', createdAt: new Date() },
    { id: 'org-cleanup-b', name: 'Org B', slug: 'org-cleanup-b', createdAt: new Date() },
  ]);
  await db.insert(user).values({ id: 'cleanup-user', name: 'Alguien', email: 'cleanup-user@ejemplo.com' });
  // grantPropertyAccess() exige que el sujeto sea miembro de la organización
  // dueña de la propiedad (gap de IDOR cerrado en auditoría) — este test
  // ejercita 'cleanup-user' en las 2 organizaciones.
  await db.insert(member).values([
    {
      id: 'member-cleanup-user-a',
      organizationId: 'org-cleanup-a',
      userId: 'cleanup-user',
      role: 'member',
      createdAt: new Date(),
    },
    {
      id: 'member-cleanup-user-b',
      organizationId: 'org-cleanup-b',
      userId: 'cleanup-user',
      role: 'member',
      createdAt: new Date(),
    },
  ]);
  await db.insert(gtmProperties).values([
    {
      alias: 'cleanup-prop-a',
      accountId: 'a-cleanup-a',
      containerId: 'c-cleanup-a',
      credentialsRef: 'r',
      activeWorkspaceId: null,
      qaEnvironmentId: null,
      organizationId: 'org-cleanup-a',
    },
    {
      alias: 'cleanup-prop-b',
      accountId: 'a-cleanup-b',
      containerId: 'c-cleanup-b',
      credentialsRef: 'r',
      activeWorkspaceId: null,
      qaEnvironmentId: null,
      organizationId: 'org-cleanup-b',
    },
  ]);
});

describe('revokeAccessOnMemberRemoved', () => {
  it('borra el acceso del usuario en esa organización, pero no en otras', async () => {
    await grantPropertyAccess('cleanup-prop-a', 'org-cleanup-a', 'cleanup-user', 'admin');
    await grantPropertyAccess('cleanup-prop-b', 'org-cleanup-b', 'cleanup-user', 'admin');

    await revokeAccessOnMemberRemoved('org-cleanup-a', 'cleanup-user');

    const remaining = await db.select().from(propertyAccess).where(eq(propertyAccess.userId, 'cleanup-user'));
    expect(remaining).toHaveLength(1);
    expect(remaining[0]!.propertyAlias).toBe('cleanup-prop-b');
  });
});

describe('revokeAccessAfterLeave', () => {
  it('revoca solo cuando la membresía ya no existe (salida por cuenta propia)', async () => {
    await db.insert(user).values({ id: 'leaver-user', name: 'Se va', email: 'leaver@ejemplo.com' });
    await db
      .insert(member)
      .values({ id: 'member-leaver', organizationId: 'org-cleanup-a', userId: 'leaver-user', role: 'member', createdAt: new Date() });
    await grantPropertyAccess('cleanup-prop-a', 'org-cleanup-a', 'leaver-user', 'approver');

    // Intento rechazado: sigue siendo miembro, no se toca nada.
    await revokeAccessAfterLeave('org-cleanup-a', 'leaver-user');
    expect(await db.select().from(propertyAccess).where(eq(propertyAccess.userId, 'leaver-user'))).toHaveLength(1);

    await db.delete(member).where(eq(member.id, 'member-leaver'));
    await revokeAccessAfterLeave('org-cleanup-a', 'leaver-user');
    expect(await db.select().from(propertyAccess).where(eq(propertyAccess.userId, 'leaver-user'))).toHaveLength(0);
  });
});

describe('detachPropertiesOnOrganizationDeleted', () => {
  it('borra los property_access de esa organización y desvincula (no borra) sus propiedades', async () => {
    await grantPropertyAccess('cleanup-prop-b', 'org-cleanup-b', 'cleanup-user', 'admin');

    await detachPropertiesOnOrganizationDeleted('org-cleanup-b');

    const remainingAccess = await db
      .select()
      .from(propertyAccess)
      .where(eq(propertyAccess.organizationId, 'org-cleanup-b'));
    expect(remainingAccess).toHaveLength(0);

    const [property] = await db.select().from(gtmProperties).where(eq(gtmProperties.alias, 'cleanup-prop-b'));
    expect(property).toBeDefined();
    expect(property!.organizationId).toBeNull();
  });
});
