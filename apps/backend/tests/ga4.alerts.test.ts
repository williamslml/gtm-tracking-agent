/**
 * apps/backend/src/ga4/alerts.ts — Fase 4 (sección 5 y D9/D11/D12). DB real
 * de test (org/propiedad/accesos/
 * preferencias), `EmailGateway` fake inyectado — mismo patrón que
 * `tests/notifications.service.test.ts`.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { db } from '../src/db/client.js';
import {
  organization,
  gtmProperties,
  member,
  propertyAccess,
  notificationPreferences,
  ga4AlertRules,
  user,
} from '../src/db/schema.js';
import { detectAndSendGa4Alerts } from '../src/ga4/alerts.js';
import type { EventHealthResult } from '../src/ga4/evaluator.js';
import type { Ga4PropertyMapping } from '../src/ga4/property-mapping.js';
import type { EmailGateway } from '../src/notifications/email-gateway.js';

function fakeGateway(): EmailGateway & { sendEmail: ReturnType<typeof vi.fn> } {
  return { sendEmail: vi.fn().mockResolvedValue(undefined) };
}

function healthResult(overrides: Partial<EventHealthResult>): EventHealthResult {
  return {
    eventName: 'purchase',
    dateHour: '2026091117',
    count: 5,
    status: 'caido',
    anomalousRise: false,
    baseline: { median: 100, mad: 2, n: 3 },
    outOfSetByCapacity: false,
    ...overrides,
  };
}

describe('detectAndSendGa4Alerts', () => {
  const ORG_ID = 'org-ga4-alerts-test';
  const ALIAS = 'sitio-ga4-alerts-test';
  const NOW = new Date('2026-09-12T02:00:00Z');

  const mapping: Ga4PropertyMapping = {
    propertyAlias: ALIAS,
    organizationId: ORG_ID,
    ga4PropertyId: '999',
    measurementId: 'G-TEST123',
    timezone: 'America/Lima',
    isDefault: true,
    state: 'active',
    lastCollectedAt: NOW,
    lastCensusAt: null,
    lastPropertyQuota: null,
    consecutiveFailures: 0,
    createdAt: NOW,
    updatedAt: NOW,
  };

  beforeEach(async () => {
    vi.clearAllMocks();
  });

  it('sin_datos/normal (sin anomalousRise) nunca disparan alerta', async () => {
    const gateway = fakeGateway();
    const summary = await detectAndSendGa4Alerts(
      mapping,
      [healthResult({ eventName: 'e-sin-datos', status: 'sin_datos' }), healthResult({ eventName: 'e-normal', status: 'normal' })],
      NOW,
      gateway
    );
    expect(gateway.sendEmail).not.toHaveBeenCalled();
    expect(summary).toEqual({ sent: 0, skipped: 2 });
  });

  it('"growth" (anomalousRise, sin regla explícita) no dispara con el minSeverity default (attention)', async () => {
    const gateway = fakeGateway();
    await detectAndSendGa4Alerts(mapping, [healthResult({ eventName: 'e-growth', status: 'normal', anomalousRise: true })], NOW, gateway);
    expect(gateway.sendEmail).not.toHaveBeenCalled();
  });

  it('"caido" con destinatarios (viewer del alias + org admin) manda un solo email a ambos, sin duplicar', async () => {
    await db.insert(organization).values({ id: ORG_ID, name: 'Org GA4 alerts', slug: ORG_ID, createdAt: new Date() });
    await db.insert(gtmProperties).values({
      alias: ALIAS,
      accountId: '111',
      containerId: '222',
      credentialsRef: 'service_account',
      organizationId: ORG_ID,
    });
    await db.insert(user).values([
      { id: 'user-viewer', name: 'Viewer', email: 'viewer@ejemplo.com' },
      { id: 'user-owner', name: 'Owner', email: 'owner@ejemplo.com' },
      { id: 'user-plain-member', name: 'Plain', email: 'plain@ejemplo.com' },
    ]);
    await db.insert(propertyAccess).values({
      id: 'pa-viewer-1',
      propertyAlias: ALIAS,
      organizationId: ORG_ID,
      userId: 'user-viewer',
      role: 'viewer',
      createdAt: new Date(),
    });
    await db.insert(member).values({ id: 'mem-owner-1', organizationId: ORG_ID, userId: 'user-owner', role: 'owner', createdAt: new Date() });
    // Miembro "member" (no owner/admin) de la misma organización — nunca debe recibir el correo salvo que también tenga property_access.
    await db.insert(member).values({ id: 'mem-plain-1', organizationId: ORG_ID, userId: 'user-plain-member', role: 'member', createdAt: new Date() });
    await db.insert(notificationPreferences).values([
      { userId: 'user-viewer', email: 'viewer@ejemplo.com', notifyGa4Alerts: true },
      { userId: 'user-owner', email: 'owner@ejemplo.com', notifyGa4Alerts: true },
      { userId: 'user-plain-member', email: 'plain@ejemplo.com', notifyGa4Alerts: true },
    ]);

    const gateway = fakeGateway();
    const summary = await detectAndSendGa4Alerts(mapping, [healthResult({ eventName: 'purchase', status: 'caido' })], NOW, gateway);

    expect(summary).toEqual({ sent: 1, skipped: 0 });
    expect(gateway.sendEmail).toHaveBeenCalledTimes(1);
    const call = gateway.sendEmail.mock.calls[0][0];
    expect(call.to).toEqual(expect.arrayContaining(['viewer@ejemplo.com', 'owner@ejemplo.com']));
    expect(call.to).not.toContain('plain@ejemplo.com');
    expect(call.subject).toContain(ALIAS);
  });

  it('respeta notifyGa4Alerts=false: ese destinatario queda afuera aunque tenga acceso', async () => {
    await db.update(notificationPreferences).set({ notifyGa4Alerts: false }).where(eq(notificationPreferences.userId, 'user-viewer'));
    const gateway = fakeGateway();
    // Cooldown de la corrida anterior sigue activo (mismo evento, sin pasar 6h) — forzamos una regla propia para no depender de ese estado y probar solo el filtro de preferencia.
    await db.insert(ga4AlertRules).values({
      id: 'rule-pref-test',
      organizationId: ORG_ID,
      propertyAlias: ALIAS,
      minSeverity: 'attention',
      enabled: true,
      cooldownHours: 0,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    const summary = await detectAndSendGa4Alerts(mapping, [healthResult({ eventName: 'purchase', status: 'caido' })], new Date(NOW.getTime() + 1000), gateway);
    expect(summary.sent).toBe(1);
    const call = gateway.sendEmail.mock.calls[0][0];
    expect(call.to).not.toContain('viewer@ejemplo.com');
    expect(call.to).toContain('owner@ejemplo.com');
  });

  it('cooldown atómico: un segundo evento del mismo (alias, evento) dentro de la ventana no reenvía', async () => {
    // Alias propio, sin `ga4_alert_rules` custom (el de ALIAS quedó con
    // cooldownHours=0 por el test anterior) — así aplica el default real de
    // 6h. Mismo ORG_ID: `user-owner` (org admin) ya recibe sin duplicar setup.
    const cooldownAlias = `${ALIAS}-cooldown`;
    await db.insert(gtmProperties).values({
      alias: cooldownAlias,
      accountId: '111',
      containerId: '225',
      credentialsRef: 'service_account',
      organizationId: ORG_ID,
    });
    const cooldownMapping: Ga4PropertyMapping = { ...mapping, propertyAlias: cooldownAlias };

    const gateway = fakeGateway();
    const first = await detectAndSendGa4Alerts(cooldownMapping, [healthResult({ eventName: 'checkout_step', status: 'caido' })], NOW, gateway);
    expect(first.sent).toBe(1);

    const second = await detectAndSendGa4Alerts(cooldownMapping, [healthResult({ eventName: 'checkout_step', status: 'caido' })], new Date(NOW.getTime() + 60 * 60 * 1000), gateway);
    expect(second).toEqual({ sent: 0, skipped: 1 });
    expect(gateway.sendEmail).toHaveBeenCalledTimes(1);

    // Pasado el cooldown (6h default), el mismo evento vuelto a caer sí reenvía.
    const afterCooldown = new Date(NOW.getTime() + 7 * 60 * 60 * 1000);
    const third = await detectAndSendGa4Alerts(cooldownMapping, [healthResult({ eventName: 'checkout_step', status: 'caido' })], afterCooldown, gateway);
    expect(third.sent).toBe(1);
    expect(gateway.sendEmail).toHaveBeenCalledTimes(2);
  });

  it('regla deshabilitada (enabled=false) omite toda la corrida sin tocar destinatarios ni cooldown', async () => {
    const disabledAlias = `${ALIAS}-disabled`;
    await db.insert(gtmProperties).values({
      alias: disabledAlias,
      accountId: '111',
      containerId: '223',
      credentialsRef: 'service_account',
      organizationId: ORG_ID,
    });
    await db.insert(ga4AlertRules).values({
      id: 'rule-disabled-test',
      organizationId: ORG_ID,
      propertyAlias: disabledAlias,
      minSeverity: 'attention',
      enabled: false,
      cooldownHours: 6,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    const disabledMapping: Ga4PropertyMapping = { ...mapping, propertyAlias: disabledAlias };
    const gateway = fakeGateway();
    const summary = await detectAndSendGa4Alerts(disabledMapping, [healthResult({ eventName: 'purchase', status: 'caido' })], NOW, gateway);
    expect(summary).toEqual({ sent: 0, skipped: 1 });
    expect(gateway.sendEmail).not.toHaveBeenCalled();
  });

  it('sin ningún destinatario con acceso/preferencia activa, consume el cooldown pero no llama al gateway', async () => {
    const orphanAlias = `${ALIAS}-sin-destinatarios`;
    const orphanOrg = `${ORG_ID}-sin-destinatarios`;
    await db.insert(organization).values({ id: orphanOrg, name: 'Org sin destinatarios', slug: orphanOrg, createdAt: new Date() });
    await db.insert(gtmProperties).values({
      alias: orphanAlias,
      accountId: '111',
      containerId: '224',
      credentialsRef: 'service_account',
      organizationId: orphanOrg,
    });
    const orphanMapping: Ga4PropertyMapping = { ...mapping, propertyAlias: orphanAlias, organizationId: orphanOrg };
    const gateway = fakeGateway();
    const summary = await detectAndSendGa4Alerts(orphanMapping, [healthResult({ eventName: 'purchase', status: 'caido' })], NOW, gateway);
    expect(summary).toEqual({ sent: 0, skipped: 1 });
    expect(gateway.sendEmail).not.toHaveBeenCalled();
  });
});
