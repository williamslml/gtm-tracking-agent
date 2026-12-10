/**
 * Retención de propiedades desconectadas (src/gtm/property-cleanup.ts) —
 * pedido explícito: "si pasa más de 90 días sin reconectar se borra". A
 * diferencia de setPropertyDisconnected (reversible), esto es un borrado
 * real y en cascada — el test cubre que TODAS las tablas relacionadas
 * quedan limpias, que la política de organización no se borra entera (solo
 * la referencia rota), y que el corte de 90 días es exacto.
 */
import { describe, it, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { db } from '../src/db/client.js';
import {
  agentManagedEntities,
  approvalRecords,
  eventContracts,
  gtmProperties,
  organization,
  pendingItems,
  platformConsents,
  propertyAccess,
  publishedEventsCatalog,
  publishHistory,
  rejections,
  tagPlacementPolicies,
  tagPlacementPolicyPairs,
  user,
} from '../src/db/schema.js';
import { cleanupExpiredDisconnectedProperties, hardDeleteProperty } from '../src/gtm/property-cleanup.js';

async function seedFullyReferencedProperty(alias: string, organizationId: string, userId: string): Promise<void> {
  await db
    .insert(gtmProperties)
    .values({ alias, accountId: 'acc-1', containerId: 'cont-1', credentialsRef: 'default', organizationId });
  await db
    .insert(agentManagedEntities)
    .values({ gtmEntityId: 'ent-1', propertyAlias: alias, entityType: 'tag', createdByAgentAt: new Date() });
  await db.insert(pendingItems).values({
    id: `pi-${alias}`,
    propertyAlias: alias,
    workspaceId: 'ws-1',
    entityType: 'tag',
    entityId: 'ent-1',
    entityName: 'Tag de test',
    requestedAt: new Date(),
  });
  await db.insert(eventContracts).values({
    id: `ec-${alias}`,
    eventName: 'evento_test',
    emitterProperty: alias,
    receiverProperty: alias,
    parametersSchema: {},
    mechanism: 'dataLayer',
  });
  await db.insert(approvalRecords).values({
    id: `ar-${alias}`,
    propertyAlias: alias,
    action: 'publish',
    containerVersionId: 'v1',
    approvedBy: 'user-1',
    approvedAt: new Date(),
  });
  await db
    .insert(rejections)
    .values({
      id: `rej-${alias}`,
      propertyAlias: alias,
      workspaceId: 'ws-1',
      rejectedBy: 'user-1',
      rejectedAt: new Date(),
    });
  await db
    .insert(publishHistory)
    .values({
      id: `ph-${alias}`,
      propertyAlias: alias,
      containerVersionId: 'v1',
      publishedAt: new Date(),
      approvedBy: 'user-1',
    });
  await db.insert(publishedEventsCatalog).values({
    id: `pec-${alias}`,
    propertyAlias: alias,
    eventName: 'evento_test',
    tagName: 'Tag',
    triggerName: 'Trigger',
    triggerCondition: 'click',
    parameters: {},
    status: 'active',
    containerVersionId: 'v1',
    publishedAt: new Date(),
    approvedBy: 'user-1',
  });
  await db
    .insert(propertyAccess)
    .values({ id: `pa-${alias}`, propertyAlias: alias, organizationId, userId, role: 'admin', createdAt: new Date() });
}

async function seedUser(email: string): Promise<string> {
  const id = randomUUID();
  await db
    .insert(user)
    .values({ id, name: 'Test', email, emailVerified: false, createdAt: new Date(), updatedAt: new Date() });
  return id;
}

describe('hardDeleteProperty', () => {
  it('borra la propiedad y TODAS las tablas relacionadas', async () => {
    const orgId = `org-cleanup-${randomUUID()}`;
    const alias = `sitio-cleanup-full-${randomUUID()}`;
    await db.insert(organization).values({ id: orgId, name: 'Org cleanup', slug: orgId, createdAt: new Date() });
    const userId = await seedUser(`cleanup-${randomUUID()}@ejemplo.com`);
    await seedFullyReferencedProperty(alias, orgId, userId);

    await hardDeleteProperty(alias);

    expect((await db.select().from(gtmProperties).where(eq(gtmProperties.alias, alias))).length).toBe(0);
    expect(
      (await db.select().from(agentManagedEntities).where(eq(agentManagedEntities.propertyAlias, alias))).length
    ).toBe(0);
    expect((await db.select().from(pendingItems).where(eq(pendingItems.propertyAlias, alias))).length).toBe(0);
    expect((await db.select().from(eventContracts).where(eq(eventContracts.emitterProperty, alias))).length).toBe(0);
    expect((await db.select().from(approvalRecords).where(eq(approvalRecords.propertyAlias, alias))).length).toBe(0);
    expect((await db.select().from(rejections).where(eq(rejections.propertyAlias, alias))).length).toBe(0);
    expect((await db.select().from(publishHistory).where(eq(publishHistory.propertyAlias, alias))).length).toBe(0);
    expect(
      (await db.select().from(publishedEventsCatalog).where(eq(publishedEventsCatalog.propertyAlias, alias))).length
    ).toBe(0);
    expect((await db.select().from(propertyAccess).where(eq(propertyAccess.propertyAlias, alias))).length).toBe(0);
  });

  it('elimina el PAR que usaba la propiedad borrada, nunca la política entera de la organización; sin pares válidos vuelve a "independent"', async () => {
    const orgId = `org-cleanup-policy-${randomUUID()}`;
    const aliasHtml = `sitio-custom-html-${randomUUID()}`;
    const aliasListener = `sitio-listener-${randomUUID()}`;
    await db.insert(organization).values({ id: orgId, name: 'Org policy', slug: orgId, createdAt: new Date() });
    await db.insert(gtmProperties).values([
      { alias: aliasHtml, accountId: 'acc-1', containerId: 'cont-1', credentialsRef: 'default', organizationId: orgId },
      {
        alias: aliasListener,
        accountId: 'acc-1',
        containerId: 'cont-2',
        credentialsRef: 'default',
        organizationId: orgId,
      },
    ]);
    await db.insert(tagPlacementPolicies).values({ organizationId: orgId, mode: 'split_by_type' });
    await db.insert(tagPlacementPolicyPairs).values({
      organizationId: orgId,
      position: 0,
      customHtmlProperty: aliasHtml,
      listenerProperty: aliasListener,
    });

    await hardDeleteProperty(aliasHtml);

    const [policy] = await db.select().from(tagPlacementPolicies).where(eq(tagPlacementPolicies.organizationId, orgId));
    expect(policy).toBeDefined();
    // Un par sin su Custom HTML no es un estado válido: el par se elimina y
    // la org vuelve al modo por default (no queda un 'split' huérfano).
    expect(policy!.mode).toBe('independent');
    const remainingPairs = await db
      .select()
      .from(tagPlacementPolicyPairs)
      .where(eq(tagPlacementPolicyPairs.organizationId, orgId));
    expect(remainingPairs).toHaveLength(0);
  });

  it('con varios pares, borrar una propiedad elimina solo el par que la usaba y el otro queda intacto (sigue "split")', async () => {
    const orgId = `org-cleanup-policy-multi-${randomUUID()}`;
    const aliasHtml = `sitio-custom-html-${randomUUID()}`;
    const aliasListener = `sitio-listener-${randomUUID()}`;
    const aliasHtml2 = `sitio-custom-html-2-${randomUUID()}`;
    const aliasListener2 = `sitio-listener-2-${randomUUID()}`;
    await db.insert(organization).values({ id: orgId, name: 'Org policy multi', slug: orgId, createdAt: new Date() });
    await db.insert(gtmProperties).values([
      { alias: aliasHtml, accountId: 'acc-multi', containerId: 'mc-1', credentialsRef: 'default', organizationId: orgId },
      {
        alias: aliasListener,
        accountId: 'acc-multi',
        containerId: 'mc-2',
        credentialsRef: 'default',
        organizationId: orgId,
      },
      { alias: aliasHtml2, accountId: 'acc-multi', containerId: 'mc-3', credentialsRef: 'default', organizationId: orgId },
      {
        alias: aliasListener2,
        accountId: 'acc-multi',
        containerId: 'mc-4',
        credentialsRef: 'default',
        organizationId: orgId,
      },
    ]);
    await db.insert(tagPlacementPolicies).values({ organizationId: orgId, mode: 'split_by_type' });
    await db.insert(tagPlacementPolicyPairs).values([
      { organizationId: orgId, position: 0, customHtmlProperty: aliasHtml, listenerProperty: aliasListener },
      { organizationId: orgId, position: 1, customHtmlProperty: aliasHtml2, listenerProperty: aliasListener2 },
    ]);

    await hardDeleteProperty(aliasHtml);

    const [policy] = await db.select().from(tagPlacementPolicies).where(eq(tagPlacementPolicies.organizationId, orgId));
    expect(policy!.mode).toBe('split_by_type');
    const remainingPairs = await db
      .select()
      .from(tagPlacementPolicyPairs)
      .where(eq(tagPlacementPolicyPairs.organizationId, orgId))
      .orderBy(tagPlacementPolicyPairs.position);
    expect(remainingPairs).toHaveLength(1);
    expect(remainingPairs[0]!.customHtmlProperty).toBe(aliasHtml2);
    expect(remainingPairs[0]!.listenerProperty).toBe(aliasListener2);
  });

  it('borra las conexiones de plataforma: un alias reutilizado no hereda consentimientos ajenos', async () => {
    const alias = `sitio-consent-${randomUUID()}`;
    await db.insert(gtmProperties).values({ alias, accountId: 'acc-1', containerId: `c-${alias}`, credentialsRef: 'default' });
    await db.insert(platformConsents).values({
      id: `pc-${alias}`,
      propertyAlias: alias,
      platform: 'meta',
      platformId: '999',
      consentedByUserId: 'user-1',
      consentedAt: new Date(),
    });

    await hardDeleteProperty(alias);

    expect((await db.select().from(platformConsents).where(eq(platformConsents.propertyAlias, alias))).length).toBe(0);
  });

  it('es idempotente — borrarla dos veces no falla', async () => {
    const orgId = `org-cleanup-idempotent-${randomUUID()}`;
    const alias = `sitio-idempotente-${randomUUID()}`;
    await db.insert(organization).values({ id: orgId, name: 'Org idempotente', slug: orgId, createdAt: new Date() });
    await db
      .insert(gtmProperties)
      .values({ alias, accountId: 'acc-1', containerId: 'cont-1', credentialsRef: 'default', organizationId: orgId });

    await hardDeleteProperty(alias);
    await expect(hardDeleteProperty(alias)).resolves.toBeUndefined();
  });
});

describe('cleanupExpiredDisconnectedProperties', () => {
  it('borra solo las desconectadas hace MÁS de 90 días, nunca las recientes ni las activas', async () => {
    const orgId = `org-retention-${randomUUID()}`;
    const aliasExpired = `sitio-vencido-${randomUUID()}`;
    const aliasRecent = `sitio-reciente-${randomUUID()}`;
    const aliasActive = `sitio-activo-${randomUUID()}`;
    await db.insert(organization).values({ id: orgId, name: 'Org retención', slug: orgId, createdAt: new Date() });

    const now = new Date('2026-06-01T00:00:00Z');
    const days = (n: number) => new Date(now.getTime() - n * 24 * 60 * 60 * 1000);

    await db.insert(gtmProperties).values([
      {
        alias: aliasExpired,
        accountId: 'acc-1',
        containerId: 'c1',
        credentialsRef: 'default',
        organizationId: orgId,
        disconnectedAt: days(91),
      },
      {
        alias: aliasRecent,
        accountId: 'acc-1',
        containerId: 'c2',
        credentialsRef: 'default',
        organizationId: orgId,
        disconnectedAt: days(10),
      },
      {
        alias: aliasActive,
        accountId: 'acc-1',
        containerId: 'c3',
        credentialsRef: 'default',
        organizationId: orgId,
        disconnectedAt: null,
      },
    ]);

    const deleted = await cleanupExpiredDisconnectedProperties(now);

    expect(deleted).toEqual([aliasExpired]);
    expect((await db.select().from(gtmProperties).where(eq(gtmProperties.alias, aliasExpired))).length).toBe(0);
    expect((await db.select().from(gtmProperties).where(eq(gtmProperties.alias, aliasRecent))).length).toBe(1);
    expect((await db.select().from(gtmProperties).where(eq(gtmProperties.alias, aliasActive))).length).toBe(1);
  });
});
