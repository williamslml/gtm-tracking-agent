/**
 * Ver src/access/property-access.ts y DATABASE.md — rol granular por
 * propiedad (M2 del plan de multitenancy). `property_access` tiene FKs
 * reales a gtm_properties/organization/user (a diferencia de
 * agent_managed_entities), así que cada test arma sus propias filas antes
 * de otorgar accesos.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { db } from '../src/db/client.js';
import { gtmProperties, member, organization, user } from '../src/db/schema.js';
import {
  getPropertyRole,
  grantPropertyAccess,
  listAccessibleProperties,
  listAccessiblePropertiesForUser,
  listPropertyAccessGrants,
  revokePropertyAccess,
} from '../src/access/property-access.js';

beforeAll(async () => {
  await db.insert(organization).values({ id: 'org-1', name: 'Org 1', slug: 'org-1', createdAt: new Date() });
  await db.insert(user).values([
    { id: 'user-viewer', name: 'Viewer', email: 'viewer@ejemplo.com' },
    { id: 'user-approver', name: 'Approver', email: 'approver@ejemplo.com' },
  ]);
  // grantPropertyAccess() exige que el sujeto sea miembro de la organización
  // dueña de la propiedad (gap de IDOR cerrado en auditoría) — ver
  // src/access/property-access.ts.
  await db.insert(member).values([
    { id: 'member-user-viewer', organizationId: 'org-1', userId: 'user-viewer', role: 'member', createdAt: new Date() },
    {
      id: 'member-user-approver',
      organizationId: 'org-1',
      userId: 'user-approver',
      role: 'member',
      createdAt: new Date(),
    },
  ]);
  await db.insert(gtmProperties).values([
    { alias: 'prop-x', accountId: 'acc-1', containerId: 'cont-1', credentialsRef: 'ref', organizationId: 'org-1' },
    { alias: 'prop-y', accountId: 'acc-1', containerId: 'cont-2', credentialsRef: 'ref', organizationId: 'org-1' },
  ]);
});

describe('grantPropertyAccess / getPropertyRole', () => {
  it('otorga un rol y lo puede leer después', async () => {
    await grantPropertyAccess('prop-x', 'org-1', 'user-viewer', 'viewer');
    await expect(getPropertyRole('prop-x', 'user-viewer', 'org-1')).resolves.toBe('viewer');
  });

  it('devuelve null si el usuario no tiene ningún rol en esa propiedad', async () => {
    await expect(getPropertyRole('prop-y', 'user-viewer', 'org-1')).resolves.toBeNull();
  });

  it('cambiar el rol de alguien que ya tenía uno lo actualiza, no duplica la fila', async () => {
    await grantPropertyAccess('prop-x', 'org-1', 'user-approver', 'viewer');
    await grantPropertyAccess('prop-x', 'org-1', 'user-approver', 'approver');

    await expect(getPropertyRole('prop-x', 'user-approver', 'org-1')).resolves.toBe('approver');
    const grants = await listPropertyAccessGrants('prop-x');
    expect(grants.filter((g) => g.userId === 'user-approver')).toHaveLength(1);
  });

  it('gap real cerrado en auditoría: sin organización activa (organizationId null), falla cerrado — nunca devuelve un rol', async () => {
    await expect(getPropertyRole('prop-x', 'user-viewer', null)).resolves.toBeNull();
  });

  it('gap real cerrado en auditoría: un property_access legítimo de OTRA organización no alcanza — el gate real que usa authorize()', async () => {
    await db.insert(organization).values({ id: 'org-3', name: 'Org 3', slug: 'org-3', createdAt: new Date() });
    // 'user-viewer' tiene 'viewer' sobre 'prop-x' en 'org-1' (arriba) — org-3 nunca le otorgó nada ahí.
    await expect(getPropertyRole('prop-x', 'user-viewer', 'org-3')).resolves.toBeNull();
  });
});

describe('grantPropertyAccess — gap de IDOR cerrado en auditoría', () => {
  it('rechaza otorgar acceso a un userId que no es miembro de la organización dueña de la propiedad', async () => {
    await db
      .insert(organization)
      .values({ id: 'org-ajena', name: 'Org ajena', slug: 'org-ajena', createdAt: new Date() });
    await db.insert(user).values({ id: 'user-de-otra-org', name: 'Ajeno', email: 'ajeno@ejemplo.com' });
    // 'user-de-otra-org' existe pero nunca fue invitado a 'org-1' (sin fila en `member`).

    await expect(grantPropertyAccess('prop-x', 'org-1', 'user-de-otra-org', 'admin')).rejects.toThrow(
      /no es integrante de la organización/
    );
    await expect(getPropertyRole('prop-x', 'user-de-otra-org', 'org-1')).resolves.toBeNull();
  });
});

describe('listPropertyAccessGrants', () => {
  it('incluye el email de cada usuario con acceso', async () => {
    const grants = await listPropertyAccessGrants('prop-x');
    expect(grants).toEqual(
      expect.arrayContaining([
        { userId: 'user-viewer', email: 'viewer@ejemplo.com', role: 'viewer' },
        { userId: 'user-approver', email: 'approver@ejemplo.com', role: 'approver' },
      ])
    );
  });
});

describe('listAccessiblePropertiesForUser', () => {
  it('solo lista las propiedades donde el usuario tiene acceso — nunca todas', async () => {
    const accessible = await listAccessiblePropertiesForUser('user-viewer', 'org-1');
    expect(accessible).toEqual([{ propertyAlias: 'prop-x', role: 'viewer', baseUrl: null, description: null, taggingStyles: ['sdk'] }]);
  });
});

describe('aislamiento entre organizaciones (fuga cross-org detectada en auditoría)', () => {
  it('un usuario con propiedades en 2 organizaciones distintas solo ve las de la organización activa', async () => {
    await db.insert(organization).values({ id: 'org-2', name: 'Org 2', slug: 'org-2', createdAt: new Date() });
    await db
      .insert(member)
      .values({
        id: 'member-user-viewer-org-2',
        organizationId: 'org-2',
        userId: 'user-viewer',
        role: 'member',
        createdAt: new Date(),
      });
    await db
      .insert(gtmProperties)
      .values({
        alias: 'prop-org-2',
        accountId: 'acc-2',
        containerId: 'cont-org-2',
        credentialsRef: 'ref',
        organizationId: 'org-2',
      });
    await grantPropertyAccess('prop-org-2', 'org-2', 'user-viewer', 'editor');

    // 'user-viewer' ya tenía 'prop-x' en 'org-1' desde el describe de arriba.
    await expect(listAccessiblePropertiesForUser('user-viewer', 'org-1')).resolves.toEqual([
      { propertyAlias: 'prop-x', role: 'viewer', baseUrl: null, description: null, taggingStyles: ['sdk'] },
    ]);
    await expect(listAccessiblePropertiesForUser('user-viewer', 'org-2')).resolves.toEqual([
      { propertyAlias: 'prop-org-2', role: 'editor', baseUrl: null, description: null, taggingStyles: ['sdk'] },
    ]);

    const org1Properties = await listAccessibleProperties('user-viewer', 'org-1');
    expect(org1Properties.map((p) => p.alias)).toEqual(['prop-x']);
    const org2Properties = await listAccessibleProperties('user-viewer', 'org-2');
    expect(org2Properties.map((p) => p.alias)).toEqual(['prop-org-2']);
  });

  it('sin organización activa (organizationId null/undefined), no devuelve nada — falla cerrado, no abierto', async () => {
    await expect(listAccessiblePropertiesForUser('user-viewer', null)).resolves.toEqual([]);
    await expect(listAccessibleProperties('user-viewer', undefined)).resolves.toEqual([]);
  });
});

// Bug real corregido (2026-09-14, hallazgo del usuario: "la descripción de
// la propiedad no se guarda"): SÍ se guardaba — `listAccessibleProperties`
// (la que alimenta `GET /api/properties`, la lista de la que se abre el
// popup de detalles) nunca seleccionaba la columna `description` en su
// SQL, así que cualquier refetch de la lista la mostraba como si nunca se
// hubiera guardado, aunque la fila en la base tuviera el valor correcto.
describe('listAccessibleProperties incluye description (bug real corregido)', () => {
  it('devuelve la descripción guardada, no undefined', async () => {
    await db.insert(gtmProperties).values({
      alias: 'prop-con-descripcion',
      accountId: 'acc-desc',
      containerId: 'cont-desc',
      credentialsRef: 'ref',
      organizationId: 'org-1',
      description: 'Tienda online de indumentaria.',
    });
    await grantPropertyAccess('prop-con-descripcion', 'org-1', 'user-viewer', 'viewer');

    const properties = await listAccessibleProperties('user-viewer', 'org-1');
    const found = properties.find((p) => p.alias === 'prop-con-descripcion');
    expect(found?.description).toBe('Tienda online de indumentaria.');
  });
});

describe('revokePropertyAccess', () => {
  it('el usuario deja de aparecer en la lista de accesos de esa propiedad', async () => {
    await grantPropertyAccess('prop-y', 'org-1', 'user-viewer', 'editor');
    await revokePropertyAccess('prop-y', 'user-viewer');

    await expect(getPropertyRole('prop-y', 'user-viewer', 'org-1')).resolves.toBeNull();
  });
});
