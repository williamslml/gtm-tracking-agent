/** Conexiones de plataformas que la persona aceptó: habilitan instalar plantillas de la galería. */
import { describe, it, expect } from 'vitest';

import {
  assertPlatformConsent,
  getActivePlatformConsent,
  getPlatformConsents,
  grantPlatformConsent,
  revokePlatformConsent,
  updatePlatformConsent,
} from '../src/gtm/platform-consents.js';

const ALIAS = 'consent-test';

describe('platform-consents', () => {
  it('sin consentimiento, assertPlatformConsent falla cerrado', async () => {
    await expect(assertPlatformConsent(ALIAS, 'meta')).rejects.toMatchObject({
      name: 'AppError',
      code: 'VALIDATION_ERROR',
    });
  });

  it('registra el consentimiento con el ID de la plataforma y lo devuelve activo', async () => {
    await grantPlatformConsent({
      propertyAlias: ALIAS,
      platform: 'ga4',
      platformId: 'G-EXAMPLE000',
      consentedBy: 'user-1',
    });

    const consent = await getActivePlatformConsent(ALIAS, 'ga4');
    expect(consent).toMatchObject({ platform: 'ga4', platformId: 'G-EXAMPLE000', consentedBy: 'user-1' });
    expect(consent?.revokedAt).toBeNull();
    await expect(assertPlatformConsent(ALIAS, 'ga4')).resolves.toMatchObject({ platform: 'ga4' });
  });

  it('volver a otorgar la MISMA conexión la actualiza (upsert) en vez de duplicarla', async () => {
    await grantPlatformConsent({
      propertyAlias: ALIAS,
      platform: 'meta',
      platformId: 'pixel-1',
      alias: 'Meta - Tienda',
      consentedBy: 'user-1',
    });
    await grantPlatformConsent({
      propertyAlias: ALIAS,
      platform: 'meta',
      platformId: 'pixel-1',
      alias: 'Meta - Principal',
      consentedBy: 'user-2',
    });

    const consents = await getPlatformConsents(ALIAS);
    expect(consents).toHaveLength(1);
    expect(consents[0]).toMatchObject({ platformId: 'pixel-1', alias: 'Meta - Principal', consentedBy: 'user-2' });
  });

  it('una conexión sin ID tampoco se duplica al otorgarla de nuevo', async () => {
    await grantPlatformConsent({ propertyAlias: ALIAS, platform: 'clarity', consentedBy: 'user-1' });
    await grantPlatformConsent({ propertyAlias: ALIAS, platform: 'clarity', consentedBy: 'user-2' });

    const consents = await getPlatformConsents(ALIAS);
    expect(consents).toHaveLength(1);
    expect(consents[0]).toMatchObject({ platformId: null, consentedBy: 'user-2' });
  });

  it('editar hacia el ID de una conexión quitada avisa con un mensaje claro (no un error interno)', async () => {
    const quitada = await grantPlatformConsent({
      propertyAlias: ALIAS,
      platform: 'meta',
      platformId: 'p-1',
      consentedBy: 'u',
    });
    await revokePlatformConsent(quitada.id);
    const viva = await grantPlatformConsent({
      propertyAlias: ALIAS,
      platform: 'meta',
      platformId: 'p-2',
      consentedBy: 'u',
    });

    await expect(updatePlatformConsent(viva.id, { platformId: 'p-1' })).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
    });
  });

  it('volver a conectar conserva el nombre corto, y lo desconectado no recupera su alcance', async () => {
    const connect = (extra: object = {}) =>
      grantPlatformConsent({ propertyAlias: ALIAS, platform: 'meta', platformId: '1', consentedBy: 'u', ...extra });
    const first = await connect({ alias: 'Principal', scope: { type: 'routes', routes: ['/pago'] } });
    expect(await connect()).toMatchObject({ alias: 'Principal', scope: { routes: ['/pago'] } });
    await revokePlatformConsent(first.id);
    expect(await connect()).toMatchObject({ alias: 'Principal', scope: null, revokedAt: null });
  });

  it('permite VARIAS conexiones de la misma plataforma (ej. 3 GA4), cada una con su alias', async () => {
    await grantPlatformConsent({
      propertyAlias: ALIAS,
      platform: 'ga4',
      platformId: 'G-1',
      alias: 'GA4 - Tienda',
      consentedBy: 'user-1',
    });
    await grantPlatformConsent({
      propertyAlias: ALIAS,
      platform: 'ga4',
      platformId: 'G-2',
      alias: 'GA4 - Blog',
      consentedBy: 'user-1',
    });

    const consents = await getPlatformConsents(ALIAS);
    expect(consents).toHaveLength(2);
    expect(consents.map((consent) => consent.alias).sort()).toEqual(['GA4 - Blog', 'GA4 - Tienda']);
    expect(new Set(consents.map((consent) => consent.id)).size).toBe(2);
  });

  it('revocar deja la fila por auditoría pero desactiva el consentimiento (assert vuelve a fallar)', async () => {
    await grantPlatformConsent({ propertyAlias: ALIAS, platform: 'tiktok', consentedBy: 'user-1' });
    await revokePlatformConsent((await getActivePlatformConsent(ALIAS, 'tiktok'))!.id);

    expect(await getActivePlatformConsent(ALIAS, 'tiktok')).toBeNull();
    await expect(assertPlatformConsent(ALIAS, 'tiktok')).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    // La fila queda (auditoría de quién consintió y cuándo).
    const consents = await getPlatformConsents(ALIAS);
    expect(consents).toHaveLength(1);
    expect(consents[0].revokedAt).not.toBeNull();
  });

  it('volver a otorgarlo después de revocar lo reactiva', async () => {
    await grantPlatformConsent({ propertyAlias: ALIAS, platform: 'bing', consentedBy: 'user-1' });
    await revokePlatformConsent((await getActivePlatformConsent(ALIAS, 'bing'))!.id);
    await grantPlatformConsent({ propertyAlias: ALIAS, platform: 'bing', consentedBy: 'user-2' });

    await expect(assertPlatformConsent(ALIAS, 'bing')).resolves.toMatchObject({ consentedBy: 'user-2' });
  });
});
