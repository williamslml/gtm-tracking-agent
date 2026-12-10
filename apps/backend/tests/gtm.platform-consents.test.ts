/**
 * Consentimiento por plataforma (`platform_consents`).
 *
 * Es el gate de seguridad del flujo de destinos: instalar una plantilla de la
 * galería mete código de terceros en el contenedor, así que solo se permite con
 * un consentimiento registrado por una acción humana (formulario del chat).
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { eq } from 'drizzle-orm';

import { db } from '../src/db/client.js';
import { platformConsents } from '../src/db/schema.js';
import {
  assertPlatformConsent,
  getActivePlatformConsent,
  getPlatformConsents,
  grantPlatformConsent,
  revokePlatformConsent,
  updatePlatformConsent,
} from '../src/gtm/platform-consents.js';

const ALIAS = 'consent-test';

beforeEach(async () => {
  await db.delete(platformConsents).where(eq(platformConsents.propertyAlias, ALIAS));
});

describe('platform-consents', () => {
  it('sin consentimiento, assertPlatformConsent falla cerrado', async () => {
    await expect(assertPlatformConsent(ALIAS, 'meta')).rejects.toMatchObject({
      name: 'AppError',
      code: 'VALIDATION_ERROR',
    });
  });

  it('registra el consentimiento con el ID de la plataforma y lo devuelve activo', async () => {
    await grantPlatformConsent({ propertyAlias: ALIAS, platform: 'ga4', platformId: 'G-EXAMPLE000', userId: 'user-1' });

    const consent = await getActivePlatformConsent(ALIAS, 'ga4');
    expect(consent).toMatchObject({ platform: 'ga4', platformId: 'G-EXAMPLE000', consentedByUserId: 'user-1' });
    expect(consent?.revokedAt).toBeNull();
    await expect(assertPlatformConsent(ALIAS, 'ga4')).resolves.toMatchObject({ platform: 'ga4' });
  });

  it('volver a otorgar la MISMA conexión la actualiza (upsert) en vez de duplicarla', async () => {
    await grantPlatformConsent({
      propertyAlias: ALIAS,
      platform: 'meta',
      platformId: 'pixel-1',
      alias: 'Meta - Tienda',
      userId: 'user-1',
    });
    await grantPlatformConsent({
      propertyAlias: ALIAS,
      platform: 'meta',
      platformId: 'pixel-1',
      alias: 'Meta - Principal',
      userId: 'user-2',
    });

    const consents = await getPlatformConsents(ALIAS);
    expect(consents).toHaveLength(1);
    expect(consents[0]).toMatchObject({ platformId: 'pixel-1', alias: 'Meta - Principal', consentedByUserId: 'user-2' });
  });

  it('una conexión sin ID tampoco se duplica al otorgarla de nuevo', async () => {
    await grantPlatformConsent({ propertyAlias: ALIAS, platform: 'clarity', userId: 'user-1' });
    await grantPlatformConsent({ propertyAlias: ALIAS, platform: 'clarity', userId: 'user-2' });

    const consents = await getPlatformConsents(ALIAS);
    expect(consents).toHaveLength(1);
    expect(consents[0]).toMatchObject({ platformId: null, consentedByUserId: 'user-2' });
  });

  it('editar hacia el ID de una conexión quitada avisa con un mensaje claro (no un error interno)', async () => {
    const quitada = await grantPlatformConsent({ propertyAlias: ALIAS, platform: 'meta', platformId: 'p-1', userId: 'u' });
    await revokePlatformConsent(quitada.id);
    const viva = await grantPlatformConsent({ propertyAlias: ALIAS, platform: 'meta', platformId: 'p-2', userId: 'u' });

    await expect(updatePlatformConsent(viva.id, { platformId: 'p-1' })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
  });

  it('permite VARIAS conexiones de la misma plataforma (ej. 3 GA4), cada una con su alias', async () => {
    await grantPlatformConsent({ propertyAlias: ALIAS, platform: 'ga4', platformId: 'G-1', alias: 'GA4 - Tienda', userId: 'user-1' });
    await grantPlatformConsent({ propertyAlias: ALIAS, platform: 'ga4', platformId: 'G-2', alias: 'GA4 - Blog', userId: 'user-1' });

    const consents = await getPlatformConsents(ALIAS);
    expect(consents).toHaveLength(2);
    expect(consents.map((consent) => consent.alias).sort()).toEqual(['GA4 - Blog', 'GA4 - Tienda']);
    expect(new Set(consents.map((consent) => consent.id)).size).toBe(2);
  });

  it('revocar deja la fila por auditoría pero desactiva el consentimiento (assert vuelve a fallar)', async () => {
    await grantPlatformConsent({ propertyAlias: ALIAS, platform: 'tiktok', userId: 'user-1' });
    await revokePlatformConsent((await getActivePlatformConsent(ALIAS, 'tiktok'))!.id);

    expect(await getActivePlatformConsent(ALIAS, 'tiktok')).toBeNull();
    await expect(assertPlatformConsent(ALIAS, 'tiktok')).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    // La fila queda (auditoría de quién consintió y cuándo).
    const consents = await getPlatformConsents(ALIAS);
    expect(consents).toHaveLength(1);
    expect(consents[0].revokedAt).not.toBeNull();
  });

  it('volver a otorgarlo después de revocar lo reactiva', async () => {
    await grantPlatformConsent({ propertyAlias: ALIAS, platform: 'bing', userId: 'user-1' });
    await revokePlatformConsent((await getActivePlatformConsent(ALIAS, 'bing'))!.id);
    await grantPlatformConsent({ propertyAlias: ALIAS, platform: 'bing', userId: 'user-2' });

    await expect(assertPlatformConsent(ALIAS, 'bing')).resolves.toMatchObject({ consentedByUserId: 'user-2' });
  });
});
