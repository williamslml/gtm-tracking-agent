/**
 * Selección visual asistida (browser/element-picks.ts) — token de un solo
 * uso detrás del botón "Abrir selector en el sitio". Mismo criterio de test
 * que approval.store.test.ts para el consumo atómico (condición dentro del
 * WHERE, race real con Promise.all).
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';

/** El link del pick ahora va firmado (ver browser/qa-links.ts): sin el secreto, crear un pick falla a propósito. */
beforeEach(() => {
  process.env.QA_LINK_SECRET = 'secreto-de-test-para-hmac';
});

let mockAppPublicUrl: string | undefined = 'https://app.ejemplo.com';
vi.mock('../src/config/app.js', () => ({
  get APP_PUBLIC_URL() {
    return mockAppPublicUrl;
  },
  APP_NAME: 'GTM Tracking Agent',
}));

const { createElementPick, getElementPick, consumeElementPick } = await import('../src/browser/element-picks.js');

afterEach(() => {
  vi.useRealTimers();
  mockAppPublicUrl = 'https://app.ejemplo.com';
});

/** Mismo decode que usa sdk/tracking-sdk.js (base64UrlDecode) — el link es autocontenido, igual que tracker_qa. */
function decodeTrackerPick(link: string): {
  id: string;
  triggerType: string;
  purpose: string;
  draftEventConfig?: unknown;
  submitUrl: string;
} {
  const encoded = new URL(link).searchParams.get('tracker_pick')!;
  return JSON.parse(Buffer.from(encoded, 'base64url').toString('utf-8'));
}

describe('createElementPick', () => {
  it('crea un pick y arma un link autocontenido (id + triggerType + purpose codificados en tracker_pick)', async () => {
    const { id, link } = await createElementPick({
      propertyAlias: 'demo',
      baseUrl: 'https://ejemplo.com/',
      triggerType: 'click',
      purpose: 'discover',
      requestedBy: 'user-1',
    });

    expect(id).toBeTruthy();
    const url = new URL(link);
    expect(url.origin + url.pathname).toBe('https://ejemplo.com/');
    const decoded = decodeTrackerPick(link);
    expect(decoded).toMatchObject({ id, triggerType: 'click', purpose: 'discover' });
    // submitUrl apunta a APP_PUBLIC_URL (la ruta pública del frontend), NUNCA al propio baseUrl del cliente.
    expect(decoded.submitUrl).toBe(`https://app.ejemplo.com/api/element-picks/${id}`);
  });

  it('sin APP_PUBLIC_URL configurada, lanza CONFIG_ERROR en vez de armar un link con un origen inventado', async () => {
    mockAppPublicUrl = undefined;

    await expect(
      createElementPick({
        propertyAlias: 'demo',
        baseUrl: 'https://ejemplo.com',
        triggerType: 'click',
        purpose: 'discover',
        requestedBy: 'user-1',
      })
    ).rejects.toMatchObject({ code: 'CONFIG_ERROR' });
  });

  it('el link conserva acentos/eñes del eventConfig en modo "validate" (round-trip UTF-8)', async () => {
    const { link } = await createElementPick({
      propertyAlias: 'demo',
      baseUrl: 'https://ejemplo.com',
      triggerType: 'click',
      purpose: 'validate',
      draftEventConfig: { id: 'evt-1', name: 'Clic en botón de compra en español', trigger: 'click' },
      requestedBy: 'user-1',
    });

    const decoded = decodeTrackerPick(link);
    expect((decoded.draftEventConfig as { name: string }).name).toBe('Clic en botón de compra en español');
  });

  it('exige eventConfig cuando purpose es "validate"', async () => {
    await expect(
      createElementPick({
        propertyAlias: 'demo',
        baseUrl: 'https://ejemplo.com',
        triggerType: 'click',
        purpose: 'validate',
        requestedBy: 'user-1',
      })
    ).rejects.toThrow(/draftEventConfig es obligatorio/);
  });

  it('con purpose "validate" y eventConfig, lo guarda para que el panel lo registre', async () => {
    const { id } = await createElementPick({
      propertyAlias: 'demo',
      baseUrl: 'https://ejemplo.com',
      triggerType: 'click',
      purpose: 'validate',
      draftEventConfig: { id: 'evt-1', name: 'compra', trigger: 'click', selector: '#btn' },
      requestedBy: 'user-1',
    });

    const record = await getElementPick(id);
    expect(record.purpose).toBe('validate');
    expect(record.draftEventConfig).toMatchObject({ id: 'evt-1', name: 'compra' });
  });
});

describe('getElementPick', () => {
  it('rechaza un id desconocido', async () => {
    await expect(getElementPick('no-existe')).rejects.toThrow(/desconocida/);
  });
});

describe('consumeElementPick', () => {
  it('consume un pick pendiente y guarda el resultado', async () => {
    const { id } = await createElementPick({
      propertyAlias: 'demo',
      baseUrl: 'https://ejemplo.com',
      triggerType: 'click',
      purpose: 'discover',
      requestedBy: 'user-1',
    });

    const consumed = await consumeElementPick(id, { section: { tagName: 'header' } });
    expect(consumed).toBe(true);

    const record = await getElementPick(id);
    expect(record.status).toBe('fulfilled');
    expect(record.result).toMatchObject({ section: { tagName: 'header' } });
    expect(record.fulfilledAt).not.toBeNull();
  });

  it('rechaza reutilizar un pick ya consumido', async () => {
    const { id } = await createElementPick({
      propertyAlias: 'demo',
      baseUrl: 'https://ejemplo.com',
      triggerType: 'click',
      purpose: 'discover',
      requestedBy: 'user-1',
    });

    await consumeElementPick(id, { ok: true });
    const secondAttempt = await consumeElementPick(id, { ok: true });
    expect(secondAttempt).toBe(false);
  });

  it('rechaza un pick vencido (10 minutos)', async () => {
    vi.useFakeTimers();
    const { id } = await createElementPick({
      propertyAlias: 'demo',
      baseUrl: 'https://ejemplo.com',
      triggerType: 'click',
      purpose: 'discover',
      requestedBy: 'user-1',
    });

    vi.advanceTimersByTime(11 * 60 * 1000);
    const consumed = await consumeElementPick(id, { ok: true });
    expect(consumed).toBe(false);
  });

  it('un id desconocido devuelve false, nunca lanza', async () => {
    await expect(consumeElementPick('no-existe', { ok: true })).resolves.toBe(false);
  });

  it('guarda screenshot cuando viene (purpose "discover", ver evidencia visual al descubrir)', async () => {
    const { id } = await createElementPick({
      propertyAlias: 'demo',
      baseUrl: 'https://ejemplo.com',
      triggerType: 'click',
      purpose: 'discover',
      requestedBy: 'user-1',
    });

    await consumeElementPick(id, { section: { tagName: 'header' } }, 'aW1hZ2Vu');

    const record = await getElementPick(id);
    expect(record.screenshot).toBe('aW1hZ2Vu');
  });

  it('screenshot queda null cuando no se pasa (purpose "validate" nunca lo manda)', async () => {
    const { id } = await createElementPick({
      propertyAlias: 'demo',
      baseUrl: 'https://ejemplo.com',
      triggerType: 'click',
      purpose: 'discover',
      requestedBy: 'user-1',
    });

    await consumeElementPick(id, { ok: true });

    const record = await getElementPick(id);
    expect(record.screenshot).toBeNull();
  });

  it('2 consumos concurrentes del MISMO pick: solo uno tiene éxito, nunca los dos (regresión de la race condition)', async () => {
    const { id } = await createElementPick({
      propertyAlias: 'demo',
      baseUrl: 'https://ejemplo.com',
      triggerType: 'click',
      purpose: 'discover',
      requestedBy: 'user-1',
    });

    const results = await Promise.all([consumeElementPick(id, { attempt: 1 }), consumeElementPick(id, { attempt: 2 })]);

    expect(results.filter(Boolean)).toHaveLength(1);
  });
});
