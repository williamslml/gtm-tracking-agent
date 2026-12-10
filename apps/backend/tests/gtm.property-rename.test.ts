/**
 * Renombrar el alias de una propiedad (src/gtm/property-rename.ts) —
 * pedido explícito: "una vez vinculado la propiedad, desde el popup de
 * detalles, se puede editar el nombre del alias". `alias` es la PRIMARY KEY
 * de gtm_properties, referenciada por ~9 tablas más (mismo set que
 * gtm.property-cleanup.test.ts) — el test cubre que TODAS quedan repunteadas
 * al alias nuevo, sin perder ninguna fila ni violar ninguna FK en el camino
 * (SQLite corre con foreign_keys=ON).
 */
import { describe, it, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { db } from '../src/db/client.js';
import {
  agentManagedEntities,
  approvalRecords,
  eventContracts,
  ga4PropertyMappings,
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
import { renamePropertyAlias } from '../src/gtm/property-rename.js';

async function seedFullyReferencedProperty(alias: string, organizationId: string, userId: string): Promise<void> {
  await db
    .insert(gtmProperties)
    .values({
      alias,
      accountId: `acc-${alias}`,
      containerId: `cont-${alias}`,
      credentialsRef: 'default',
      organizationId,
    });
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

describe('renamePropertyAlias', () => {
  it('renombra la propiedad y repunta TODAS las tablas relacionadas al alias nuevo, sin perder ninguna fila', async () => {
    const orgId = `org-rename-${randomUUID()}`;
    const oldAlias = `sitio-viejo-${randomUUID()}`;
    const newAlias = `sitio-nuevo-${randomUUID()}`;
    await db.insert(organization).values({ id: orgId, name: 'Org rename', slug: orgId, createdAt: new Date() });
    const userId = await seedUser(`rename-${randomUUID()}@ejemplo.com`);
    await seedFullyReferencedProperty(oldAlias, orgId, userId);

    const renamed = await renamePropertyAlias(oldAlias, newAlias);

    expect(renamed.alias).toBe(newAlias);
    expect(renamed.accountId).toBe(`acc-${oldAlias}`); // el contenedor de GTM no cambia al renombrar, solo el alias

    // El alias viejo no queda en NINGUNA tabla.
    expect((await db.select().from(gtmProperties).where(eq(gtmProperties.alias, oldAlias))).length).toBe(0);
    expect(
      (await db.select().from(agentManagedEntities).where(eq(agentManagedEntities.propertyAlias, oldAlias))).length
    ).toBe(0);
    expect((await db.select().from(pendingItems).where(eq(pendingItems.propertyAlias, oldAlias))).length).toBe(0);
    expect((await db.select().from(eventContracts).where(eq(eventContracts.emitterProperty, oldAlias))).length).toBe(0);
    expect((await db.select().from(eventContracts).where(eq(eventContracts.receiverProperty, oldAlias))).length).toBe(
      0
    );
    expect((await db.select().from(approvalRecords).where(eq(approvalRecords.propertyAlias, oldAlias))).length).toBe(0);
    expect((await db.select().from(rejections).where(eq(rejections.propertyAlias, oldAlias))).length).toBe(0);
    expect((await db.select().from(publishHistory).where(eq(publishHistory.propertyAlias, oldAlias))).length).toBe(0);
    expect(
      (await db.select().from(publishedEventsCatalog).where(eq(publishedEventsCatalog.propertyAlias, oldAlias))).length
    ).toBe(0);
    expect((await db.select().from(propertyAccess).where(eq(propertyAccess.propertyAlias, oldAlias))).length).toBe(0);

    // Y SÍ queda, exactamente igual, bajo el alias nuevo.
    expect((await db.select().from(gtmProperties).where(eq(gtmProperties.alias, newAlias))).length).toBe(1);
    expect(
      (await db.select().from(agentManagedEntities).where(eq(agentManagedEntities.propertyAlias, newAlias))).length
    ).toBe(1);
    expect((await db.select().from(pendingItems).where(eq(pendingItems.propertyAlias, newAlias))).length).toBe(1);
    expect((await db.select().from(eventContracts).where(eq(eventContracts.emitterProperty, newAlias))).length).toBe(1);
    expect((await db.select().from(eventContracts).where(eq(eventContracts.receiverProperty, newAlias))).length).toBe(
      1
    );
    expect((await db.select().from(approvalRecords).where(eq(approvalRecords.propertyAlias, newAlias))).length).toBe(1);
    expect((await db.select().from(rejections).where(eq(rejections.propertyAlias, newAlias))).length).toBe(1);
    expect((await db.select().from(publishHistory).where(eq(publishHistory.propertyAlias, newAlias))).length).toBe(1);
    expect(
      (await db.select().from(publishedEventsCatalog).where(eq(publishedEventsCatalog.propertyAlias, newAlias))).length
    ).toBe(1);
    expect((await db.select().from(propertyAccess).where(eq(propertyAccess.propertyAlias, newAlias))).length).toBe(1);
  });

  it('actualiza tag_placement_policy_pairs (customHtmlProperty/listenerProperty) al alias nuevo, sin tocar la otra propiedad del par', async () => {
    const orgId = `org-rename-policy-${randomUUID()}`;
    const aliasHtml = `sitio-custom-html-${randomUUID()}`;
    const aliasHtmlNuevo = `sitio-custom-html-nuevo-${randomUUID()}`;
    const aliasListener = `sitio-listener-${randomUUID()}`;
    await db.insert(organization).values({ id: orgId, name: 'Org rename policy', slug: orgId, createdAt: new Date() });
    await db.insert(gtmProperties).values([
      {
        alias: aliasHtml,
        accountId: `acc-${aliasHtml}`,
        containerId: `cont-${aliasHtml}`,
        credentialsRef: 'default',
        organizationId: orgId,
      },
      {
        alias: aliasListener,
        accountId: `acc-${aliasListener}`,
        containerId: `cont-${aliasListener}`,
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

    await renamePropertyAlias(aliasHtml, aliasHtmlNuevo);

    const [pair] = await db
      .select()
      .from(tagPlacementPolicyPairs)
      .where(eq(tagPlacementPolicyPairs.organizationId, orgId));
    expect(pair!).toBeDefined();
    expect(pair!.customHtmlProperty).toBe(aliasHtmlNuevo);
    expect(pair!.listenerProperty).toBe(aliasListener); // la otra propiedad, intacta
  });

  it('rechaza si ya existe una propiedad con el alias nuevo', async () => {
    const orgId = `org-rename-conflict-${randomUUID()}`;
    const aliasA = `sitio-a-${randomUUID()}`;
    const aliasB = `sitio-b-${randomUUID()}`;
    await db.insert(organization).values({ id: orgId, name: 'Org conflicto', slug: orgId, createdAt: new Date() });
    await db.insert(gtmProperties).values([
      {
        alias: aliasA,
        accountId: `acc-${aliasA}`,
        containerId: `cont-${aliasA}`,
        credentialsRef: 'default',
        organizationId: orgId,
      },
      {
        alias: aliasB,
        accountId: `acc-${aliasB}`,
        containerId: `cont-${aliasB}`,
        credentialsRef: 'default',
        organizationId: orgId,
      },
    ]);

    await expect(renamePropertyAlias(aliasA, aliasB)).rejects.toMatchObject({
      name: 'AppError',
      code: 'VALIDATION_ERROR',
    });
    // No tocó nada — las dos siguen existiendo tal cual estaban.
    expect((await db.select().from(gtmProperties).where(eq(gtmProperties.alias, aliasA))).length).toBe(1);
    expect((await db.select().from(gtmProperties).where(eq(gtmProperties.alias, aliasB))).length).toBe(1);
  });

  it('rechaza un alias nuevo vacío', async () => {
    const orgId = `org-rename-empty-${randomUUID()}`;
    const alias = `sitio-vacio-${randomUUID()}`;
    await db.insert(organization).values({ id: orgId, name: 'Org vacío', slug: orgId, createdAt: new Date() });
    await db
      .insert(gtmProperties)
      .values({
        alias,
        accountId: `acc-${alias}`,
        containerId: `cont-${alias}`,
        credentialsRef: 'default',
        organizationId: orgId,
      });

    await expect(renamePropertyAlias(alias, '   ')).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
  });

  it('si el alias nuevo es igual al viejo, no hace nada y devuelve la propiedad tal cual', async () => {
    const orgId = `org-rename-noop-${randomUUID()}`;
    const alias = `sitio-mismo-${randomUUID()}`;
    await db.insert(organization).values({ id: orgId, name: 'Org noop', slug: orgId, createdAt: new Date() });
    await db
      .insert(gtmProperties)
      .values({
        alias,
        accountId: `acc-${alias}`,
        containerId: `cont-${alias}`,
        credentialsRef: 'default',
        organizationId: orgId,
      });

    const result = await renamePropertyAlias(alias, alias);
    expect(result.alias).toBe(alias);
    expect((await db.select().from(gtmProperties).where(eq(gtmProperties.alias, alias))).length).toBe(1);
  });

  it('conserva el vínculo GA4 y las conexiones de plataforma (las FK con cascade las borraban)', async () => {
    const orgId = `org-rename-ga4-${randomUUID()}`;
    const oldAlias = `sitio-ga4-viejo-${randomUUID()}`;
    const newAlias = `sitio-ga4-nuevo-${randomUUID()}`;
    await db.insert(organization).values({ id: orgId, name: 'Org rename ga4', slug: orgId, createdAt: new Date() });
    await db.insert(gtmProperties).values({
      alias: oldAlias,
      accountId: `acc-${oldAlias}`,
      containerId: `cont-${oldAlias}`,
      credentialsRef: 'default',
      organizationId: orgId,
    });
    await db.insert(ga4PropertyMappings).values({
      propertyAlias: oldAlias,
      organizationId: orgId,
      ga4PropertyId: '123',
      measurementId: 'G-TEST',
      timezone: 'UTC',
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    await db.insert(platformConsents).values({
      id: `pc-${oldAlias}`,
      propertyAlias: oldAlias,
      platform: 'meta',
      platformId: '999',
      consentedByUserId: 'user-1',
      consentedAt: new Date(),
    });

    await renamePropertyAlias(oldAlias, newAlias);

    expect((await db.select().from(ga4PropertyMappings).where(eq(ga4PropertyMappings.propertyAlias, newAlias))).length).toBe(1);
    expect((await db.select().from(platformConsents).where(eq(platformConsents.propertyAlias, newAlias))).length).toBe(1);
    expect((await db.select().from(platformConsents).where(eq(platformConsents.propertyAlias, oldAlias))).length).toBe(0);
  });

  it('funciona igual para una propiedad DESCONECTADA (renombrar no requiere que esté activa)', async () => {
    const orgId = `org-rename-disconnected-${randomUUID()}`;
    const oldAlias = `sitio-desc-viejo-${randomUUID()}`;
    const newAlias = `sitio-desc-nuevo-${randomUUID()}`;
    await db.insert(organization).values({ id: orgId, name: 'Org rename desc', slug: orgId, createdAt: new Date() });
    await db.insert(gtmProperties).values({
      alias: oldAlias,
      accountId: 'acc-1',
      containerId: 'cont-1',
      credentialsRef: 'default',
      organizationId: orgId,
      disconnectedAt: new Date(),
    });

    const renamed = await renamePropertyAlias(oldAlias, newAlias);
    expect(renamed.alias).toBe(newAlias);
    const [row] = await db.select().from(gtmProperties).where(eq(gtmProperties.alias, newAlias));
    expect(row!.disconnectedAt).toBeInstanceOf(Date); // sigue desconectada, solo cambió el nombre
  });
});
