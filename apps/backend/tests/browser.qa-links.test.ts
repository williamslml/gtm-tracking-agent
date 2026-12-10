/**
 * Links de QA manual firmados (browser/qa-links.ts) — la firma que impide que
 * un tercero arme el `?tracker_qa=` a mano e inyecte eventos arbitrarios en el
 * sitio de un cliente. La verificación es del lado del servidor a propósito
 * (el SDK es JS público: una clave embebida ahí sería legible).
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';

const { buildManualQaLink, signPayload, verifySignedPayload } = await import('../src/browser/qa-links.js');

const SECRET = 'secreto-de-test-para-hmac';

beforeEach(() => {
  process.env.QA_LINK_SECRET = SECRET;
});

afterEach(() => {
  vi.useRealTimers();
  delete process.env.QA_LINK_SECRET;
});

function decodeQaLink(link: string): {
  p: Record<string, unknown>;
  s: string;
  expectedEvent?: string;
  eventConfig?: Record<string, unknown>;
} {
  const encoded = new URL(link).searchParams.get('tracker_qa')!;
  return JSON.parse(Buffer.from(encoded, 'base64url').toString('utf-8'));
}

describe('buildManualQaLink', () => {
  it('arma el link con el payload firmado y conserva la URL del sitio', () => {
    const { link, expiresAt } = buildManualQaLink({
      baseUrl: 'https://sitio-del-cliente.com/oferta',
      expectedEvent: 'Click Hero',
      eventConfig: { id: 'evt-1', name: 'Click Hero', trigger: 'click' },
    });

    const url = new URL(link);
    expect(url.origin + url.pathname).toBe('https://sitio-del-cliente.com/oferta');

    const { p, s } = decodeQaLink(link);
    expect(p).toMatchObject({ baseUrl: 'https://sitio-del-cliente.com/oferta', expectedEvent: 'Click Hero' });
    expect((p.eventConfig as { name: string }).name).toBe('Click Hero');
    expect(typeof s).toBe('string');
    expect(s.length).toBeGreaterThan(0);
    expect(expiresAt.getTime()).toBeGreaterThan(Date.now());
  });

  it('incluye los campos del formato viejo — compatibilidad transitoria con el SDK ya desplegado', () => {
    const { link } = buildManualQaLink({
      baseUrl: 'https://ejemplo.com',
      expectedEvent: 'Click Hero',
      eventConfig: { id: 'evt-1', name: 'Click Hero' },
    });

    // El SDK 1.2.3 (publicado, sin verificación) todavía lee estos campos; el
    // módulo nuevo solo usa `p` después de que el backend valide `s`.
    const envelope = decodeQaLink(link);
    expect(envelope.expectedEvent).toBe('Click Hero');
    expect(envelope.eventConfig).toMatchObject({ id: 'evt-1' });
    expect(envelope.p).toMatchObject({ expectedEvent: 'Click Hero' });
  });

  it('conserva acentos y eñes del eventConfig (round-trip UTF-8)', () => {
    const { link } = buildManualQaLink({
      baseUrl: 'https://ejemplo.com',
      expectedEvent: 'Clic en botón',
      eventConfig: { name: 'Clic en botón de compra en español' },
    });

    const { p } = decodeQaLink(link);
    expect((p.eventConfig as { name: string }).name).toBe('Clic en botón de compra en español');
  });
});

describe('verifySignedPayload', () => {
  const payload = () => ({
    baseUrl: 'https://ejemplo.com',
    expectedEvent: 'Click Hero',
    eventConfig: { id: 'evt-1' },
    exp: Date.now() + 60_000,
  });

  it('acepta un payload firmado por el backend', () => {
    const p = payload();
    expect(verifySignedPayload(p, signPayload(p))).toBe(true);
  });

  it('la firma no depende del orden en que se serializaron las claves', () => {
    const p = payload();
    const firma = signPayload(p);
    // Mismas claves en otro orden (payload "rearmado" por el cliente). Se usa
    // el MISMO `p` (mismo `exp`): volver a llamar a `payload()` regeneraba el
    // vencimiento con otro `Date.now()` y la firma no coincidía por eso, no
    // por el orden de las claves.
    const reordenado = { exp: p.exp, eventConfig: p.eventConfig, expectedEvent: p.expectedEvent, baseUrl: p.baseUrl };
    expect(verifySignedPayload(reordenado, firma)).toBe(true);
  });

  it('rechaza un payload manipulado (el eventConfig cambia, la firma no)', () => {
    const p = payload();
    const firma = signPayload(p);
    const manipulado = { ...p, expectedEvent: 'Compra Fabricada', eventConfig: { id: 'evt-1', name: 'purchase' } };
    expect(verifySignedPayload(manipulado, firma)).toBe(false);
  });

  it('rechaza una firma inventada', () => {
    expect(verifySignedPayload(payload(), 'firma-inventada')).toBe(false);
  });

  it('rechaza un payload vencido aunque la firma sea válida', () => {
    vi.useFakeTimers();
    const p = payload();
    const firma = signPayload(p);

    vi.advanceTimersByTime(11 * 60 * 1000);
    expect(verifySignedPayload(p, firma)).toBe(false);
  });

  it('rechaza formas inválidas sin lanzar', () => {
    const firma = signPayload(payload());
    expect(verifySignedPayload(null, firma)).toBe(false);
    expect(verifySignedPayload({}, firma)).toBe(false);
    expect(verifySignedPayload(payload(), '')).toBe(false);
    expect(verifySignedPayload({ ...payload(), exp: 'no-es-numero' }, firma)).toBe(false);
    // El shape específico de cada link (campos de QA o de pick) lo valida
    // quien lo consume, no la firma: acá solo se prueba que el backend lo
    // emitió y que no venció.
    expect(verifySignedPayload(payload(), 'otra-firma')).toBe(false);
  });

  it('sin QA_LINK_SECRET configurada, firmar falla con CONFIG_ERROR (nunca con un secreto inventado)', () => {
    delete process.env.QA_LINK_SECRET;
    expect(() => signPayload(payload())).toThrow(/QA_LINK_SECRET no está configurada/);
  });
});
