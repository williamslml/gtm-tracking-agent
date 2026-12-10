/**
 * apps/backend/src/ga4/property-mapping.ts — CRUD del mapeo GA4↔GTM y el
 * cross-check de vinculación (ancla 8, Fase 1).
 * Mockea `googleapis` para las dos APIs involucradas: GA4 Admin (discovery,
 * `ga4/client.ts`) y Tag Manager (lectura del tag GA4 Configuration,
 * `gtm/client.ts`) — mismo patrón que el resto de tests del repo.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const propertiesGet = vi.fn();
const dataStreamsList = vi.fn();
const tagsList = vi.fn();

vi.mock('googleapis', () => ({
  google: {
    auth: {
      GoogleAuth: vi.fn(function () {
        return {};
      }),
      OAuth2: vi.fn(function () {
        return { setCredentials: vi.fn() };
      }),
    },
    analyticsadmin: vi.fn(() => ({
      accountSummaries: { list: vi.fn() },
      properties: { get: propertiesGet, dataStreams: { list: dataStreamsList } },
    })),
    analyticsdata: vi.fn(() => ({})),
    tagmanager: vi.fn(() => ({
      accounts: { containers: { workspaces: { tags: { list: tagsList } } } },
    })),
  },
}));

const { db } = await import('../src/db/client.js');
const { organization, gtmProperties } = await import('../src/db/schema.js');
const { resetGa4ClientCache } = await import('../src/ga4/client.js');
const { resetGtmClientCache } = await import('../src/gtm/client.js');
const {
  getGa4PropertyMapping,
  createGa4PropertyMapping,
  updateGa4PropertyMapping,
  deleteGa4PropertyMapping,
  revalidateGa4PropertyMapping,
} = await import('../src/ga4/property-mapping.js');

const ORG_ID = 'org-ga4-mapping-test';
const OTHER_ORG_ID = 'org-ga4-mapping-other-test';
const ALIAS = 'sitio-ga4-test';

function mockGa4Discovery(measurementId: string | null, timeZone = 'America/Lima') {
  propertiesGet.mockResolvedValue({ data: { name: 'properties/999', timeZone } });
  dataStreamsList.mockResolvedValue({
    data: {
      dataStreams: measurementId ? [{ type: 'WEB_DATA_STREAM', webStreamData: { measurementId } }] : [],
    },
  });
}

function mockGtmTags(tags: Array<{ type: string; parameter?: Array<{ key: string; value: string }> }>) {
  tagsList.mockResolvedValue({ data: { tag: tags } });
}

beforeAll(async () => {
  await db.insert(organization).values([
    { id: ORG_ID, name: 'Org GA4 mapping', slug: ORG_ID, createdAt: new Date() },
    { id: OTHER_ORG_ID, name: 'Org GA4 mapping ajena', slug: OTHER_ORG_ID, createdAt: new Date() },
  ]);
  await db.insert(gtmProperties).values({
    alias: ALIAS,
    accountId: '111',
    containerId: '222',
    credentialsRef: 'service_account',
    activeWorkspaceId: 'ws-1',
    organizationId: ORG_ID,
  });
});

beforeEach(() => {
  vi.clearAllMocks();
  resetGa4ClientCache();
  resetGtmClientCache();
});

describe('createGa4PropertyMapping', () => {
  it('measurementId coincide con el tag gaawc del contenedor → state "active"', async () => {
    mockGa4Discovery('G-MATCH123');
    mockGtmTags([{ type: 'gaawc', parameter: [{ key: 'measurementId', value: 'G-MATCH123' }] }]);
    const mapping = await createGa4PropertyMapping(ORG_ID, ALIAS, { ga4PropertyId: '999' });
    expect(mapping.state).toBe('active');
    expect(mapping.measurementId).toBe('G-MATCH123');
    expect(mapping.timezone).toBe('America/Lima');
    await deleteGa4PropertyMapping(ORG_ID, ALIAS);
  });

  it('measurementId NO coincide con el tag del contenedor → state "warning"', async () => {
    mockGa4Discovery('G-EXPECTED');
    mockGtmTags([{ type: 'gaawc', parameter: [{ key: 'measurementId', value: 'G-OTHER' }] }]);
    const mapping = await createGa4PropertyMapping(ORG_ID, ALIAS, { ga4PropertyId: '999' });
    expect(mapping.state).toBe('warning');
    await deleteGa4PropertyMapping(ORG_ID, ALIAS);
  });

  it('sin ningún tag GA4 Configuration en el contenedor → state "warning"', async () => {
    mockGa4Discovery('G-EXPECTED');
    mockGtmTags([]);
    const mapping = await createGa4PropertyMapping(ORG_ID, ALIAS, { ga4PropertyId: '999' });
    expect(mapping.state).toBe('warning');
    await deleteGa4PropertyMapping(ORG_ID, ALIAS);
  });

  it('un Google tag (gtag_config) también sirve de origen del measurementId', async () => {
    mockGa4Discovery('G-GTAG');
    mockGtmTags([{ type: 'gtag_config', parameter: [{ key: 'measurementId', value: 'G-GTAG' }] }]);
    const mapping = await createGa4PropertyMapping(ORG_ID, ALIAS, { ga4PropertyId: '999' });
    expect(mapping.state).toBe('active');
    await deleteGa4PropertyMapping(ORG_ID, ALIAS);
  });

  it('la propiedad GA4 sin ningún data stream web → rechaza (VALIDATION_ERROR)', async () => {
    mockGa4Discovery(null);
    await expect(createGa4PropertyMapping(ORG_ID, ALIAS, { ga4PropertyId: '999' })).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
    });
  });

  it('la SA de GA4 no puede leer la propiedad (403) → rechaza, nunca crea el mapeo con datos a medias', async () => {
    propertiesGet.mockRejectedValue({ code: 403 });
    await expect(createGa4PropertyMapping(ORG_ID, ALIAS, { ga4PropertyId: '999' })).rejects.toMatchObject({
      code: 'GA4_PERMISSION_DENIED',
    });
    await expect(getGa4PropertyMapping(ALIAS)).resolves.toBeNull();
  });

  it('si falla la lectura de tags en GTM (ej. red), degrada a "warning" en vez de lanzar', async () => {
    mockGa4Discovery('G-ANY');
    tagsList.mockRejectedValue(new Error('network error'));
    const mapping = await createGa4PropertyMapping(ORG_ID, ALIAS, { ga4PropertyId: '999' });
    expect(mapping.state).toBe('warning');
    await deleteGa4PropertyMapping(ORG_ID, ALIAS);
  });

  it('alias de GTM inexistente → rechaza', async () => {
    mockGa4Discovery('G-ANY');
    await expect(createGa4PropertyMapping(ORG_ID, 'alias-que-no-existe', { ga4PropertyId: '999' })).rejects.toThrow();
  });

  it('ya existe un mapeo para ese alias → rechaza en vez de duplicar (1:1)', async () => {
    mockGa4Discovery('G-FIRST');
    mockGtmTags([{ type: 'gaawc', parameter: [{ key: 'measurementId', value: 'G-FIRST' }] }]);
    await createGa4PropertyMapping(ORG_ID, ALIAS, { ga4PropertyId: '999' });
    await expect(createGa4PropertyMapping(ORG_ID, ALIAS, { ga4PropertyId: '888' })).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
    });
    await deleteGa4PropertyMapping(ORG_ID, ALIAS);
  });
});

describe('updateGa4PropertyMapping / deleteGa4PropertyMapping / getGa4PropertyMapping', () => {
  beforeEach(async () => {
    mockGa4Discovery('G-INITIAL');
    mockGtmTags([{ type: 'gaawc', parameter: [{ key: 'measurementId', value: 'G-INITIAL' }] }]);
    await createGa4PropertyMapping(ORG_ID, ALIAS, { ga4PropertyId: '999' });
  });

  it('actualiza el ga4PropertyId, re-descubre measurementId/timezone y recalcula el state', async () => {
    mockGa4Discovery('G-UPDATED', 'America/Bogota');
    mockGtmTags([{ type: 'gaawc', parameter: [{ key: 'measurementId', value: 'G-DISTINTO' }] }]);
    const updated = await updateGa4PropertyMapping(ORG_ID, ALIAS, { ga4PropertyId: '1000' });
    expect(updated.ga4PropertyId).toBe('1000');
    expect(updated.measurementId).toBe('G-UPDATED');
    expect(updated.timezone).toBe('America/Bogota');
    expect(updated.state).toBe('warning');
  });

  it('una organización ajena no puede editar ni borrar el mapeo de otra (aislamiento por organizationId)', async () => {
    await expect(updateGa4PropertyMapping(OTHER_ORG_ID, ALIAS, { ga4PropertyId: '1000' })).rejects.toMatchObject({
      code: 'GA4_NOT_FOUND',
    });
    await expect(deleteGa4PropertyMapping(OTHER_ORG_ID, ALIAS)).rejects.toMatchObject({ code: 'GA4_NOT_FOUND' });
  });

  it('borra el mapeo — getGa4PropertyMapping vuelve a devolver null', async () => {
    await deleteGa4PropertyMapping(ORG_ID, ALIAS);
    await expect(getGa4PropertyMapping(ALIAS)).resolves.toBeNull();
  });

  // Cada `it` de este describe parte de un mapeo recién creado (beforeEach
  // de arriba) — se borra al final para que el siguiente `beforeEach` no
  // choque con el 1:1 de `createGa4PropertyMapping`. Tolerante a que el
  // propio test ya lo haya borrado (delete-mapping ya lo ejercita).
  afterEach(async () => {
    const mapping = await getGa4PropertyMapping(ALIAS);
    if (mapping) await deleteGa4PropertyMapping(mapping.organizationId, ALIAS);
  });
});

describe('revalidateGa4PropertyMapping', () => {
  it('reusa el measurementId ya guardado (no vuelve a llamar discovery de GA4) y solo relee el tag de GTM', async () => {
    mockGa4Discovery('G-STABLE');
    mockGtmTags([{ type: 'gaawc', parameter: [{ key: 'measurementId', value: 'G-STABLE' }] }]);
    await createGa4PropertyMapping(ORG_ID, ALIAS, { ga4PropertyId: '999' });
    vi.clearAllMocks();

    mockGtmTags([]); // el tag desapareció del contenedor
    const revalidated = await revalidateGa4PropertyMapping(ALIAS);
    expect(revalidated.state).toBe('warning');
    expect(revalidated.measurementId).toBe('G-STABLE');
    expect(propertiesGet).not.toHaveBeenCalled();
    expect(dataStreamsList).not.toHaveBeenCalled();

    await deleteGa4PropertyMapping(ORG_ID, ALIAS);
  });

  it('sin ningún mapeo para el alias → rechaza (GA4_NOT_FOUND)', async () => {
    await expect(revalidateGa4PropertyMapping('alias-sin-mapeo')).rejects.toMatchObject({ code: 'GA4_NOT_FOUND' });
  });
});
