/**
 * Política de ubicación de tags por tipo (apps/backend/src/gtm/tag-placement-policy.ts)
 * — ver ARCHITECTURE.md sección 12.5. Los pares concretos viven en
 * `tag_placement_policy_pairs`.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { eq } from 'drizzle-orm';
import { db } from '../src/db/client.js';
import { gtmProperties, organization, tagPlacementPolicies, tagPlacementPolicyPairs } from '../src/db/schema.js';
import { getTagPlacementPolicy, setTagPlacementPolicy } from '../src/gtm/tag-placement-policy.js';

const ORG_ID = 'org-tag-placement-test';
const PROP_A = 'tag-placement-prop-a';
const PROP_B = 'tag-placement-prop-b';
const PROP_C = 'tag-placement-prop-c';
const PROP_D = 'tag-placement-prop-d';

beforeAll(async () => {
  await db.insert(organization).values({ id: ORG_ID, name: 'Org tag placement', slug: ORG_ID, createdAt: new Date() });
  await db.insert(gtmProperties).values([
    { alias: PROP_A, accountId: 'a', containerId: 'c1', credentialsRef: 'r', organizationId: ORG_ID },
    { alias: PROP_B, accountId: 'a', containerId: 'c2', credentialsRef: 'r', organizationId: ORG_ID },
    { alias: PROP_C, accountId: 'a', containerId: 'c3', credentialsRef: 'r', organizationId: ORG_ID },
    { alias: PROP_D, accountId: 'a', containerId: 'c4', credentialsRef: 'r', organizationId: ORG_ID },
  ]);
});

describe('getTagPlacementPolicy', () => {
  it('sin fila configurada, devuelve independent con pairs vacíos por default', async () => {
    await expect(getTagPlacementPolicy('org-sin-politica-nunca-configurada')).resolves.toEqual({
      mode: 'independent',
      pairs: [],
    });
  });
});

describe('setTagPlacementPolicy', () => {
  it('rechaza split_by_type sin ningún par', async () => {
    await expect(setTagPlacementPolicy(ORG_ID, { mode: 'split_by_type' })).rejects.toMatchObject({
      name: 'AppError',
      code: 'VALIDATION_ERROR',
    });
  });

  it('rechaza un par con la misma propiedad para los dos tipos', async () => {
    await expect(
      setTagPlacementPolicy(ORG_ID, {
        mode: 'split_by_type',
        pairs: [{ customHtmlProperty: PROP_A, listenerProperty: PROP_A }],
      })
    ).rejects.toMatchObject({ name: 'AppError', code: 'VALIDATION_ERROR' });
  });

  it('rechaza un alias repetido entre pares (cada propiedad tiene un solo rol)', async () => {
    await expect(
      setTagPlacementPolicy(ORG_ID, {
        mode: 'split_by_type',
        pairs: [
          { customHtmlProperty: PROP_A, listenerProperty: PROP_B },
          { customHtmlProperty: PROP_A, listenerProperty: PROP_C },
        ],
      })
    ).rejects.toMatchObject({ name: 'AppError', code: 'VALIDATION_ERROR' });
  });

  it('guarda split_by_type con un par y lo devuelve en la siguiente lectura', async () => {
    const result = await setTagPlacementPolicy(ORG_ID, {
      mode: 'split_by_type',
      pairs: [{ customHtmlProperty: PROP_A, listenerProperty: PROP_B }],
    });

    expect(result).toEqual({
      mode: 'split_by_type',
      pairs: [{ customHtmlProperty: PROP_A, listenerProperty: PROP_B }],
    });
    await expect(getTagPlacementPolicy(ORG_ID)).resolves.toEqual(result);
  });

  it('guarda varios pares y mantiene su orden (position parte de la PK)', async () => {
    const result = await setTagPlacementPolicy(ORG_ID, {
      mode: 'split_by_type',
      pairs: [
        { customHtmlProperty: PROP_A, listenerProperty: PROP_B },
        { customHtmlProperty: PROP_C, listenerProperty: PROP_D },
      ],
    });

    expect(result.pairs).toEqual([
      { customHtmlProperty: PROP_A, listenerProperty: PROP_B },
      { customHtmlProperty: PROP_C, listenerProperty: PROP_D },
    ]);
    const rows = await db
      .select()
      .from(tagPlacementPolicyPairs)
      .where(eq(tagPlacementPolicyPairs.organizationId, ORG_ID));
    expect(rows).toHaveLength(2);
    expect(rows[0]!.position).toBe(0);
    expect(rows[1]!.position).toBe(1);
  });

  it('reescribir pares reemplaza por completo los viejos, no acumula', async () => {
    await setTagPlacementPolicy(ORG_ID, {
      mode: 'split_by_type',
      pairs: [
        { customHtmlProperty: PROP_A, listenerProperty: PROP_B },
        { customHtmlProperty: PROP_C, listenerProperty: PROP_D },
      ],
    });

    const result = await setTagPlacementPolicy(ORG_ID, {
      mode: 'split_by_type',
      pairs: [{ customHtmlProperty: PROP_D, listenerProperty: PROP_C }],
    });

    expect(result.pairs).toEqual([{ customHtmlProperty: PROP_D, listenerProperty: PROP_C }]);
    const rows = await db
      .select()
      .from(tagPlacementPolicyPairs)
      .where(eq(tagPlacementPolicyPairs.organizationId, ORG_ID));
    expect(rows).toHaveLength(1);
  });

  it('volver a independent limpia los pares guardados (no quedan huérfanos de un split anterior)', async () => {
    await setTagPlacementPolicy(ORG_ID, {
      mode: 'split_by_type',
      pairs: [{ customHtmlProperty: PROP_A, listenerProperty: PROP_B }],
    });

    const result = await setTagPlacementPolicy(ORG_ID, { mode: 'independent' });

    expect(result).toEqual({ mode: 'independent', pairs: [] });
    const rows = await db
      .select()
      .from(tagPlacementPolicyPairs)
      .where(eq(tagPlacementPolicyPairs.organizationId, ORG_ID));
    expect(rows).toHaveLength(0);
  });

  it('upsert: llamar dos veces no duplica la fila de la política ni deja pares colgados', async () => {
    await setTagPlacementPolicy(ORG_ID, {
      mode: 'split_by_type',
      pairs: [{ customHtmlProperty: PROP_A, listenerProperty: PROP_B }],
    });
    await setTagPlacementPolicy(ORG_ID, { mode: 'independent' });
    await setTagPlacementPolicy(ORG_ID, {
      mode: 'split_by_type',
      pairs: [{ customHtmlProperty: PROP_B, listenerProperty: PROP_A }],
    });

    const rows = await db.select().from(tagPlacementPolicyPairs).where(eq(tagPlacementPolicyPairs.organizationId, ORG_ID));
    expect(rows).toHaveLength(1);
    const policyRows = await db.select().from(tagPlacementPolicies).where(eq(tagPlacementPolicies.organizationId, ORG_ID));
    expect(policyRows).toHaveLength(1);
  });
});