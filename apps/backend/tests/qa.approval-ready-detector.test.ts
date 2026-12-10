/**
 * src/qa/approval-ready-detector.ts — gap real cerrado (pedido explícito del
 * usuario): `sendApprovalReadyEmail` ya existía pero nada la disparaba. Acá
 * se prueba la lógica de negocio (cuándo se considera "el workspace
 * terminó", a quién le llega) inyectando el gateway de email, mismo patrón
 * que notifications.service.test.ts.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import { db } from '../src/db/client.js';
import {
  gtmProperties,
  notificationPreferences,
  organization,
  pendingItems,
  propertyAccess,
  user,
} from '../src/db/schema.js';
import { notifyIfWorkspaceQaComplete } from '../src/qa/approval-ready-detector.js';

const sendEmail = vi.fn().mockResolvedValue(undefined);
vi.mock('../src/notifications/resend-gateway.js', () => ({ getEmailGateway: () => ({ sendEmail }) }));

beforeEach(() => {
  vi.clearAllMocks();
});

async function seedProperty(alias: string, workspaceId: string, organizationId: string): Promise<void> {
  await db.insert(gtmProperties).values({
    alias,
    accountId: `acc-${alias}`,
    containerId: `cont-${alias}`,
    credentialsRef: 'ref',
    activeWorkspaceId: workspaceId,
    qaEnvironmentId: null,
    organizationId,
  });
}

async function seedItem(
  id: string,
  propertyAlias: string | null,
  workspaceId: string,
  entityName: string,
  qaStatus: 'pending' | 'approved' | 'in_review' | 'paused'
): Promise<void> {
  await db.insert(pendingItems).values({
    id,
    propertyAlias,
    workspaceId,
    entityType: 'tag',
    entityId: `entity-${id}`,
    entityName,
    requestedAt: new Date(),
    qaStatus,
  });
}

async function seedApprover(
  propertyAlias: string,
  organizationId: string,
  userId: string,
  email: string,
  role: 'viewer' | 'editor' | 'approver' | 'admin',
  notifyApprovalReady = true
): Promise<void> {
  await db
    .insert(user)
    .values({ id: userId, name: 'Test', email, emailVerified: true, createdAt: new Date(), updatedAt: new Date() });
  await db
    .insert(propertyAccess)
    .values({ id: `pa-${randomUUID()}`, propertyAlias, organizationId, userId, role, createdAt: new Date() });
  await db.insert(notificationPreferences).values({ userId, email, notifyApprovalReady, notifyPublished: true });
}

describe('notifyIfWorkspaceQaComplete', () => {
  it('no reenvía el aviso si el lote resuelto no cambió (idempotencia)', async () => {
    // Cada re-corrida de QA sobre un workspace ya resuelto reenviaba el email y
    // listaba aprobados históricos (auditoría 2026-09-19). El cursor queda en la
    // propiedad porque el workspace rota en cada versión.
    const alias = `prop-${randomUUID().slice(0, 8)}`;
    const workspaceId = `ws-${randomUUID().slice(0, 8)}`;
    const orgId = `org-${randomUUID()}`;
    await db.insert(organization).values({ id: orgId, name: 'Org', slug: orgId, createdAt: new Date() });
    await seedProperty(alias, workspaceId, orgId);
    const itemId = `item-${randomUUID().slice(0, 8)}`;
    await seedItem(itemId, alias, workspaceId, '[Agent] Tag', 'approved');
    await seedApprover(alias, orgId, `user-${randomUUID().slice(0, 8)}`, `idem-${randomUUID().slice(0, 8)}@ejemplo.com`, 'approver');

    await notifyIfWorkspaceQaComplete(itemId);
    const enviosPrimeraVez = sendEmail.mock.calls.length;
    expect(enviosPrimeraVez).toBeGreaterThan(0);

    // Segunda corrida sobre el mismo lote: no se vuelve a avisar.
    await notifyIfWorkspaceQaComplete(itemId);
    expect(sendEmail.mock.calls.length).toBe(enviosPrimeraVez);
  });

  it('no manda nada si todavía queda algún item en pending', async () => {
    const orgId = `org-${randomUUID()}`;
    await db.insert(organization).values({ id: orgId, name: 'Org', slug: orgId, createdAt: new Date() });
    const alias = `sitio-${randomUUID()}`;
    await seedProperty(alias, 'ws-1', orgId);
    await seedItem('item-1', alias, 'ws-1', 'Tag A', 'approved');
    await seedItem('item-2', alias, 'ws-1', 'Tag B', 'pending');
    await seedApprover(alias, orgId, 'user-approver', 'approver@ejemplo.com', 'approver');

    await notifyIfWorkspaceQaComplete('item-1');

    expect(sendEmail).not.toHaveBeenCalled();
  });

  it('cuando el ÚLTIMO item termina, avisa a cada approver+ con el resumen completo del workspace', async () => {
    const orgId = `org-${randomUUID()}`;
    await db.insert(organization).values({ id: orgId, name: 'Org', slug: orgId, createdAt: new Date() });
    const alias = `sitio-${randomUUID()}`;
    await seedProperty(alias, 'ws-2', orgId);
    await seedItem('item-3', alias, 'ws-2', 'Tag pasó', 'approved');
    await seedItem('item-4', alias, 'ws-2', 'Tag a revisar', 'in_review');
    await seedApprover(alias, orgId, 'user-approver-2', 'approver2@ejemplo.com', 'approver');

    await notifyIfWorkspaceQaComplete('item-4');

    expect(sendEmail).toHaveBeenCalledTimes(1);
    expect(sendEmail).toHaveBeenCalledWith(expect.objectContaining({ to: 'approver2@ejemplo.com' }));
  });

  it('avisa a TODOS los approver+ de la propiedad, no solo a quien disparó el QA', async () => {
    const orgId = `org-${randomUUID()}`;
    await db.insert(organization).values({ id: orgId, name: 'Org', slug: orgId, createdAt: new Date() });
    const alias = `sitio-${randomUUID()}`;
    await seedProperty(alias, 'ws-3', orgId);
    await seedItem('item-5', alias, 'ws-3', 'Tag', 'approved');
    await seedApprover(alias, orgId, 'user-approver-3', 'approver3@ejemplo.com', 'approver');
    await seedApprover(alias, orgId, 'user-admin-3', 'admin3@ejemplo.com', 'admin');
    await seedApprover(alias, orgId, 'user-editor-3', 'editor3@ejemplo.com', 'editor');

    await notifyIfWorkspaceQaComplete('item-5');

    expect(sendEmail).toHaveBeenCalledTimes(2);
    const recipients = sendEmail.mock.calls.map((call) => call[0].to);
    expect(recipients).toEqual(expect.arrayContaining(['approver3@ejemplo.com', 'admin3@ejemplo.com']));
    expect(recipients).not.toContain('editor3@ejemplo.com');
  });

  it('respeta la preferencia individual de cada approver (notifyApprovalReady)', async () => {
    const orgId = `org-${randomUUID()}`;
    await db.insert(organization).values({ id: orgId, name: 'Org', slug: orgId, createdAt: new Date() });
    const alias = `sitio-${randomUUID()}`;
    await seedProperty(alias, 'ws-4', orgId);
    await seedItem('item-6', alias, 'ws-4', 'Tag', 'approved');
    await seedApprover(alias, orgId, 'user-approver-4', 'approver4@ejemplo.com', 'approver', false);

    await notifyIfWorkspaceQaComplete('item-6');

    expect(sendEmail).not.toHaveBeenCalled();
  });

  it('si todos los items terminan en "paused" (nada que reportar), no manda nada', async () => {
    const orgId = `org-${randomUUID()}`;
    await db.insert(organization).values({ id: orgId, name: 'Org', slug: orgId, createdAt: new Date() });
    const alias = `sitio-${randomUUID()}`;
    await seedProperty(alias, 'ws-5', orgId);
    await seedItem('item-7', alias, 'ws-5', 'Tag', 'paused');
    await seedApprover(alias, orgId, 'user-approver-5', 'approver5@ejemplo.com', 'approver');

    await notifyIfWorkspaceQaComplete('item-7');

    expect(sendEmail).not.toHaveBeenCalled();
  });

  it('en una fila legacy sin propertyAlias, no revienta y no manda nada', async () => {
    await seedItem('item-8', null, 'ws-6', 'Tag', 'approved');

    await expect(notifyIfWorkspaceQaComplete('item-8')).resolves.toBeUndefined();
    expect(sendEmail).not.toHaveBeenCalled();
  });
});
