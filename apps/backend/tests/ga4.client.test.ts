/**
 * apps/backend/src/ga4/client.ts — Monitoreo GA4 (Fase 1). Mockea
 * `googleapis` igual que los tests de
 * `gtm/client.ts` (ver tests/gtm.property-lifecycle-routes.test.ts).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const accountSummariesList = vi.fn();
const propertiesGet = vi.fn();
const dataStreamsList = vi.fn();

vi.mock('googleapis', () => ({
  google: {
    auth: {
      GoogleAuth: vi.fn(function () {
        return {};
      }),
    },
    analyticsadmin: vi.fn(() => ({
      accountSummaries: { list: accountSummariesList },
      properties: { get: propertiesGet, dataStreams: { list: dataStreamsList } },
    })),
    analyticsdata: vi.fn(() => ({})),
  },
}));

describe('ga4/client.ts', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    const { resetGa4ClientCache } = await import('../src/ga4/client.js');
    resetGa4ClientCache();
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

    it('getGa4Client() es un singleton (no reconstruye google.analyticsadmin en cada llamada)', async () => {
    const { google } = await import('googleapis');
    const { getGa4Client } = await import('../src/ga4/client.js');
    getGa4Client();
    getGa4Client();
    expect(google.analyticsadmin).toHaveBeenCalledTimes(1);
  });

  it('listAccountSummaries pagina hasta agotar nextPageToken', async () => {
    accountSummariesList
      .mockResolvedValueOnce({ data: { accountSummaries: [{ name: 'accountSummaries/1' }], nextPageToken: 'p2' } })
      .mockResolvedValueOnce({ data: { accountSummaries: [{ name: 'accountSummaries/2' }] } });
    const { getGa4Client } = await import('../src/ga4/client.js');
    const result = await getGa4Client().listAccountSummaries();
    expect(result).toEqual([{ name: 'accountSummaries/1' }, { name: 'accountSummaries/2' }]);
    expect(accountSummariesList).toHaveBeenCalledTimes(2);
  });

  it('getProperty arma el name con el prefijo "properties/"', async () => {
    propertiesGet.mockResolvedValue({ data: { name: 'properties/123', timeZone: 'America/Lima' } });
    const { getGa4Client } = await import('../src/ga4/client.js');
    const property = await getGa4Client().getProperty('123');
    expect(propertiesGet).toHaveBeenCalledWith({ name: 'properties/123' });
    expect(property.timeZone).toBe('America/Lima');
  });

  it('listDataStreams pagina y arma el parent con el prefijo "properties/"', async () => {
    dataStreamsList.mockResolvedValueOnce({
      data: { dataStreams: [{ type: 'WEB_DATA_STREAM', webStreamData: { measurementId: 'G-ABC123' } }] },
    });
    const { getGa4Client } = await import('../src/ga4/client.js');
    const streams = await getGa4Client().listDataStreams('123');
    expect(dataStreamsList).toHaveBeenCalledWith(expect.objectContaining({ parent: 'properties/123' }));
    expect(streams).toHaveLength(1);
  });

  it('findWebMeasurementId devuelve null si no hay ningún stream WEB_DATA_STREAM', async () => {
    const { findWebMeasurementId } = await import('../src/ga4/client.js');
    expect(findWebMeasurementId([{ type: 'ANDROID_APP_DATA_STREAM' }])).toBeNull();
  });

  it('findWebMeasurementId devuelve el measurementId del primer stream web', async () => {
    const { findWebMeasurementId } = await import('../src/ga4/client.js');
    expect(
      findWebMeasurementId([
        { type: 'IOS_APP_DATA_STREAM' },
        { type: 'WEB_DATA_STREAM', webStreamData: { measurementId: 'G-XYZ999' } },
      ])
    ).toBe('G-XYZ999');
  });

  it('wrapGa4Error clasifica 403 como GA4_PERMISSION_DENIED (nunca lanza un error GTM_*)', async () => {
    const { wrapGa4Error } = await import('../src/ga4/client.js');
    const error = wrapGa4Error({ code: 403 }, 'getProperty(123)');
    expect(error.code).toBe('GA4_PERMISSION_DENIED');
  });

  it('wrapGa4Error clasifica 404 como GA4_NOT_FOUND y 429 como GA4_QUOTA_EXCEEDED (retryable)', async () => {
    const { wrapGa4Error } = await import('../src/ga4/client.js');
    expect(wrapGa4Error({ code: 404 }, 'ctx').code).toBe('GA4_NOT_FOUND');
    const quotaError = wrapGa4Error({ code: 429 }, 'ctx');
    expect(quotaError.code).toBe('GA4_QUOTA_EXCEEDED');
    expect(quotaError.retryable).toBe(true);
  });
});
