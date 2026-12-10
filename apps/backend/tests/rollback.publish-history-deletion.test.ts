/**
 * src/rollback/publish-history-deletion.ts — pedido explícito: el botón
 * "Borrar" del Historial borra de verdad, con un plazo máximo de 30 días
 * durante el cual se puede cancelar. Mirrorea el patrón de
 * apps/backend/tests/auth.organization-deletion.test.ts.
 */
import { describe, it, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { db } from '../src/db/client.js';
import { publishHistory } from '../src/db/schema.js';
import {
  PUBLISH_HISTORY_DELETION_GRACE_DAYS,
  cancelPublishHistoryDeletion,
  cleanupExpiredPublishHistoryDeletions,
  requestPublishHistoryDeletion,
} from '../src/rollback/publish-history-deletion.js';

async function seedEntry(
  propertyAlias: string,
  publishedAt: Date,
  overrides: Partial<typeof publishHistory.$inferInsert> = {}
): Promise<string> {
  const id = `publish-${randomUUID()}`;
  await db.insert(publishHistory).values({
    id,
    propertyAlias,
    containerVersionId: `v-${id}`,
    publishedAt,
    approvedBy: 'test@ejemplo.com',
    isRollback: false,
    rolledBackFromVersionId: null,
    ...overrides,
  });
  return id;
}

describe('requestPublishHistoryDeletion', () => {
  it('rechaza borrar la versión vigente (la más reciente por publishedAt)', async () => {
    const alias = `hist-${randomUUID()}`;
    const liveId = await seedEntry(alias, new Date('2026-06-01T00:00:00Z'));
    await seedEntry(alias, new Date('2026-05-01T00:00:00Z'));

    await expect(requestPublishHistoryDeletion(alias, liveId)).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    const [row] = await db.select().from(publishHistory).where(eq(publishHistory.id, liveId));
    expect(row!.deletedAt).toBeNull();
  });

  it('marca deletedAt en una versión no vigente y devuelve los días restantes', async () => {
    const alias = `hist-${randomUUID()}`;
    await seedEntry(alias, new Date('2026-06-01T00:00:00Z'));
    const oldId = await seedEntry(alias, new Date('2026-05-01T00:00:00Z'));

    const result = await requestPublishHistoryDeletion(alias, oldId);

    expect(result.daysUntilDeletion).toBe(PUBLISH_HISTORY_DELETION_GRACE_DAYS);
    const [row] = await db.select().from(publishHistory).where(eq(publishHistory.id, oldId));
    expect(row!.deletedAt).not.toBeNull();
  });

  it('pedirlo de nuevo es idempotente, no reinicia el plazo', async () => {
    const alias = `hist-${randomUUID()}`;
    await seedEntry(alias, new Date('2026-06-01T00:00:00Z'));
    const oldId = await seedEntry(alias, new Date('2026-05-01T00:00:00Z'));

    const first = await requestPublishHistoryDeletion(alias, oldId);
    const second = await requestPublishHistoryDeletion(alias, oldId);

    // `deletedAt` se guarda con precisión de segundos (mode: 'timestamp') — comparar
    // en esa misma precisión evita un falso negativo por el truncado del round-trip.
    expect(Math.floor(second.deletedAt.getTime() / 1000)).toBe(Math.floor(first.deletedAt.getTime() / 1000));
  });

  it('rechaza un id que no pertenece a esa propiedad', async () => {
    const alias = `hist-${randomUUID()}`;
    const otherAlias = `hist-otra-${randomUUID()}`;
    const id = await seedEntry(otherAlias, new Date('2026-05-01T00:00:00Z'));

    await expect(requestPublishHistoryDeletion(alias, id)).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
  });
});

describe('cancelPublishHistoryDeletion', () => {
  it('limpia deletedAt de una versión pendiente de borrado', async () => {
    const alias = `hist-${randomUUID()}`;
    await seedEntry(alias, new Date('2026-06-01T00:00:00Z'));
    const oldId = await seedEntry(alias, new Date('2026-05-01T00:00:00Z'));
    await requestPublishHistoryDeletion(alias, oldId);

    await cancelPublishHistoryDeletion(alias, oldId);

    const [row] = await db.select().from(publishHistory).where(eq(publishHistory.id, oldId));
    expect(row!.deletedAt).toBeNull();
  });

  it('rechaza cancelar una versión que no tiene borrado pendiente', async () => {
    const alias = `hist-${randomUUID()}`;
    const id = await seedEntry(alias, new Date('2026-05-01T00:00:00Z'));

    await expect(cancelPublishHistoryDeletion(alias, id)).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
  });
});

describe('cleanupExpiredPublishHistoryDeletions', () => {
  it(`purga definitivamente una versión con borrado pedido hace más de ${PUBLISH_HISTORY_DELETION_GRACE_DAYS} días`, async () => {
    const alias = `hist-${randomUUID()}`;
    const now = new Date('2026-06-01T00:00:00Z');
    const vencido = new Date(now.getTime() - (PUBLISH_HISTORY_DELETION_GRACE_DAYS + 1) * 24 * 60 * 60 * 1000);
    const id = await seedEntry(alias, new Date('2026-05-01T00:00:00Z'), { deletedAt: vencido });

    const purgedIds = await cleanupExpiredPublishHistoryDeletions(now);

    expect(purgedIds).toContain(id);
    expect((await db.select().from(publishHistory).where(eq(publishHistory.id, id))).length).toBe(0);
  });

  it('no toca versiones cuyo plazo todavía no venció', async () => {
    const alias = `hist-${randomUUID()}`;
    const now = new Date('2026-06-01T00:00:00Z');
    const reciente = new Date(now.getTime() - 3 * 24 * 60 * 60 * 1000);
    const id = await seedEntry(alias, new Date('2026-05-01T00:00:00Z'), { deletedAt: reciente });

    const purgedIds = await cleanupExpiredPublishHistoryDeletions(now);

    expect(purgedIds).not.toContain(id);
    expect((await db.select().from(publishHistory).where(eq(publishHistory.id, id))).length).toBe(1);
  });

  it('no toca versiones sin borrado pedido', async () => {
    const alias = `hist-${randomUUID()}`;
    const id = await seedEntry(alias, new Date('2026-05-01T00:00:00Z'));

    const purgedIds = await cleanupExpiredPublishHistoryDeletions(new Date('2026-06-01T00:00:00Z'));

    expect(purgedIds).not.toContain(id);
    expect((await db.select().from(publishHistory).where(eq(publishHistory.id, id))).length).toBe(1);
  });
});
