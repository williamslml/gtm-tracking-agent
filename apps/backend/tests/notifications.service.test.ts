/**
 * Ver ARCHITECTURE.md 14.4 — el gateway se inyecta (mismo patrón que
 * GtmClient recibiendo tagmanager_v2.Tagmanager) para probar la lógica de
 * negocio (a quién, con qué asunto) sin tocar el SDK de Resend.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { db } from '../src/db/client.js';
import { member, gtmProperties, notificationPreferences, organization, propertyAccess, publishHistory, user } from '../src/db/schema.js';
import { sendApprovalReadyEmail, sendPublishedEmail, sendRollbackEmail } from '../src/notifications/service.js';
import type { EmailGateway } from '../src/notifications/email-gateway.js';

function fakeGateway(): EmailGateway & { sendEmail: ReturnType<typeof vi.fn> } {
  return { sendEmail: vi.fn().mockResolvedValue(undefined) };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('sendApprovalReadyEmail', () => {
  it('no envía nada si el usuario no tiene preferencias registradas', async () => {
    const gateway = fakeGateway();
    await sendApprovalReadyEmail('usuario-sin-prefs', 'ws-1', { approved: [], inReview: [] }, gateway);
    expect(gateway.sendEmail).not.toHaveBeenCalled();
  });

  it('no envía nada si notifyApprovalReady está desactivado', async () => {
    await db.insert(notificationPreferences).values({
      userId: 'u-off',
      email: 'u-off@ejemplo.com',
      notifyApprovalReady: false,
      notifyPublished: true,
    });
    const gateway = fakeGateway();

    await sendApprovalReadyEmail('u-off', 'ws-1', { approved: [], inReview: [] }, gateway);

    expect(gateway.sendEmail).not.toHaveBeenCalled();
  });

  it('envía al email de las preferencias, resolviendo la propiedad por workspace activo', async () => {
    await db.insert(notificationPreferences).values({
      userId: 'u-on',
      email: 'u-on@ejemplo.com',
      notifyApprovalReady: true,
      notifyPublished: true,
    });
    await db.insert(gtmProperties).values({
      alias: 'propiedad-demo',
      accountId: 'acc-propiedad-demo',
      containerId: 'cont-propiedad-demo',
      credentialsRef: 'ref',
      activeWorkspaceId: 'ws-activo',
      qaEnvironmentId: null,
    });
    const gateway = fakeGateway();

    await sendApprovalReadyEmail('u-on', 'ws-activo', { approved: ['generate_lead'], inReview: [] }, gateway);

    expect(gateway.sendEmail).toHaveBeenCalledWith(
      expect.objectContaining({ to: 'u-on@ejemplo.com', subject: expect.stringContaining('propiedad-demo') })
    );
  });

  it('con un segundo correo guardado, le llega a los dos (no solo si el primero falla)', async () => {
    await db.insert(notificationPreferences).values({
      userId: 'u-secondary',
      email: 'u-secondary@ejemplo.com',
      secondaryEmail: 'respaldo@ejemplo.com',
      notifyApprovalReady: true,
      notifyPublished: true,
    });
    await db.insert(gtmProperties).values({
      alias: 'propiedad-secondary',
      accountId: 'acc-propiedad-secondary',
      containerId: 'cont-propiedad-secondary',
      credentialsRef: 'ref',
      activeWorkspaceId: 'ws-secondary',
      qaEnvironmentId: null,
    });
    const gateway = fakeGateway();

    await sendApprovalReadyEmail('u-secondary', 'ws-secondary', { approved: ['generate_lead'], inReview: [] }, gateway);

    expect(gateway.sendEmail).toHaveBeenCalledWith(
      expect.objectContaining({ to: ['u-secondary@ejemplo.com', 'respaldo@ejemplo.com'] })
    );
  });
});

describe('sendPublishedEmail', () => {
  // Bug real de auditoría: el único caller (gtm_publish_version) pasa el
  // EMAIL de quien aprobó (`approval.approvedBy`, session.email), nunca su
  // userId real de Better Auth — sendPublishedEmail tiene que resolverlo
  // internamente contra la tabla `user`, nunca asumir que el string que
  // recibe ya es el userId (ver src/notifications/service.ts).
  it('no envía nada si no existe un usuario de Better Auth con ese email', async () => {
    const gateway = fakeGateway();

    await sendPublishedEmail('nadie@ejemplo.com', 'v1', gateway);

    expect(gateway.sendEmail).not.toHaveBeenCalled();
  });

  it('no envía nada si notifyPublished está desactivado', async () => {
    await db.insert(user).values({ id: 'u-pub-off', name: 'Off', email: 'off@ejemplo.com' });
    await db.insert(notificationPreferences).values({
      userId: 'u-pub-off',
      email: 'x@ejemplo.com',
      notifyApprovalReady: true,
      notifyPublished: false,
    });
    const gateway = fakeGateway();

    await sendPublishedEmail('off@ejemplo.com', 'v1', gateway);

    expect(gateway.sendEmail).not.toHaveBeenCalled();
  });

  it('resuelve el email de quien aprobó a su userId real y envía resolviendo la propiedad desde publish_history', async () => {
    await db.insert(user).values({ id: 'u-pub-on', name: 'María', email: 'maria@ejemplo.com' });
    await db.insert(notificationPreferences).values({
      userId: 'u-pub-on',
      email: 'pub@ejemplo.com',
      notifyApprovalReady: true,
      notifyPublished: true,
    });
    await db.insert(publishHistory).values({
      id: 'h1',
      propertyAlias: 'propiedad-b',
      containerVersionId: 'v-99',
      publishedAt: new Date(),
      approvedBy: 'maria@ejemplo.com',
      isRollback: false,
      rolledBackFromVersionId: null,
    });
    const gateway = fakeGateway();

    // Mismo email que approval.approvedBy — nunca el userId directo.
    await sendPublishedEmail('maria@ejemplo.com', 'v-99', gateway);

    expect(gateway.sendEmail).toHaveBeenCalledWith(
      expect.objectContaining({ to: 'pub@ejemplo.com', subject: expect.stringContaining('propiedad-b') })
    );
  });
});

describe('sendRollbackEmail', () => {
  it('nunca consulta preferencias (se envía aunque estén desactivadas), pero solo a quien tiene acceso a la propiedad', async () => {
    await db.insert(organization).values({ id: 'org-rollback', name: 'Org rollback', slug: 'org-rollback', createdAt: new Date() });
    await db.insert(gtmProperties).values({
      alias: 'propiedad-c',
      accountId: '111',
      containerId: '222',
      credentialsRef: 'service_account',
      organizationId: 'org-rollback',
    });
    await db.insert(user).values([
      { id: 'r1', name: 'Con acceso', email: 'r1@ejemplo.com' },
      { id: 'r2', name: 'Sin acceso', email: 'r2@ejemplo.com' },
    ]);
    await db.insert(propertyAccess).values({
      id: 'pa-r1',
      propertyAlias: 'propiedad-c',
      organizationId: 'org-rollback',
      userId: 'r1',
      role: 'viewer',
      createdAt: new Date(),
    });
    await db.insert(notificationPreferences).values([
      { userId: 'r1', email: 'r1@ejemplo.com', notifyApprovalReady: false, notifyPublished: false },
      { userId: 'r2', email: 'r2@ejemplo.com', notifyApprovalReady: false, notifyPublished: false },
    ]);
    const gateway = fakeGateway();

    await sendRollbackEmail(
      'propiedad-c',
      { fromVersionId: '47', toVersionId: '46', rolledBackBy: 'maria@ejemplo.com', rolledBackAt: new Date() },
      gateway
    );

    const [[payload]] = (gateway.sendEmail as ReturnType<typeof vi.fn>).mock.calls;
    expect(payload.to).toContain('r1@ejemplo.com');
    // `r2` no tiene acceso a la propiedad: el rollback de OTRA organización no
    // lo notifica (hallazgo real de auditoría: antes se avisaba a todo el
    // sistema por leer `notification_preferences` sin filtrar).
    expect(payload.to).not.toContain('r2@ejemplo.com');
  });

  it('incluye también el segundo correo de cada destinatario que tenga uno guardado', async () => {
    await db.insert(organization).values({ id: 'org-rollback-2', name: 'Org rollback 2', slug: 'org-rollback-2', createdAt: new Date() });
    await db.insert(gtmProperties).values({
      alias: 'propiedad-d',
      accountId: '333',
      containerId: '444',
      credentialsRef: 'service_account',
      organizationId: 'org-rollback-2',
    });
    await db.insert(user).values([
      { id: 'r3', name: 'Con acceso', email: 'r3@ejemplo.com' },
      { id: 'r4', name: 'Owner de la org', email: 'r4@ejemplo.com' },
    ]);
    await db.insert(propertyAccess).values({
      id: 'pa-r3',
      propertyAlias: 'propiedad-d',
      organizationId: 'org-rollback-2',
      userId: 'r3',
      role: 'editor',
      createdAt: new Date(),
    });
    // `r4` no está en property_access pero es owner de la organización dueña:
    // entra por el segundo grupo de la audiencia.
    await db.insert(member).values({
      id: 'member-r4',
      organizationId: 'org-rollback-2',
      userId: 'r4',
      role: 'owner',
      createdAt: new Date(),
    });
    await db.insert(notificationPreferences).values([
      {
        userId: 'r3',
        email: 'r3@ejemplo.com',
        secondaryEmail: 'respaldo3@ejemplo.com',
        notifyApprovalReady: false,
        notifyPublished: false,
      },
      { userId: 'r4', email: 'r4@ejemplo.com', notifyApprovalReady: false, notifyPublished: false },
    ]);
    const gateway = fakeGateway();

    await sendRollbackEmail(
      'propiedad-d',
      { fromVersionId: '47', toVersionId: '46', rolledBackBy: 'maria@ejemplo.com', rolledBackAt: new Date() },
      gateway
    );

    expect(gateway.sendEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        to: expect.arrayContaining(['r3@ejemplo.com', 'respaldo3@ejemplo.com', 'r4@ejemplo.com']),
      })
    );
  });
});
