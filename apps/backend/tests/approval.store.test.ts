/**
 * Ver SECURITY.md (regla no negociable) — este es el único punto donde se
 * verifica que una publicación real esté respaldada por una acción humana.
 */
import { describe, it, expect } from 'vitest';
import { eq } from 'drizzle-orm';
import {
  APPROVAL_RECORD_TTL_MS,
  createApprovalRecord,
  getApprovalRecord,
  releaseApprovalRecord,
  verifyAndConsumeApprovalRecord,
} from '../src/approval/store.js';
import { db } from '../src/db/client.js';
import { approvalRecords } from '../src/db/schema.js';

describe('approval store', () => {
  it('crea un registro y lo puede leer de vuelta', async () => {
    const { id } = await createApprovalRecord({
      propertyAlias: 'demo',
      action: 'publish',
      containerVersionId: 'v1',
      approvedBy: 'maria@ejemplo.com',
    });

    const record = await getApprovalRecord(id);
    expect(record.propertyAlias).toBe('demo');
    expect(record.action).toBe('publish');
    expect(record.usedAt).toBeNull();
  });

  it('verifica y consume un registro válido', async () => {
    const { id } = await createApprovalRecord({
      propertyAlias: 'demo',
      action: 'publish',
      containerVersionId: 'v1',
      approvedBy: 'maria@ejemplo.com',
    });

    const record = await verifyAndConsumeApprovalRecord({
      id,
      propertyAlias: 'demo',
      action: 'publish',
      containerVersionId: 'v1',
    });

    expect(record.approvedBy).toBe('maria@ejemplo.com');
    const after = await getApprovalRecord(id);
    expect(after.usedAt).not.toBeNull();
  });

  it('rechaza reutilizar un approvalRecordId ya consumido', async () => {
    const { id } = await createApprovalRecord({
      propertyAlias: 'demo',
      action: 'publish',
      containerVersionId: 'v1',
      approvedBy: 'maria@ejemplo.com',
    });
    await verifyAndConsumeApprovalRecord({ id, propertyAlias: 'demo', action: 'publish', containerVersionId: 'v1' });

    await expect(
      verifyAndConsumeApprovalRecord({ id, propertyAlias: 'demo', action: 'publish', containerVersionId: 'v1' })
    ).rejects.toThrow(/ya se usó/);
  });

  it('rechaza si la propiedad no coincide', async () => {
    const { id } = await createApprovalRecord({
      propertyAlias: 'demo',
      action: 'publish',
      containerVersionId: 'v1',
      approvedBy: 'maria@ejemplo.com',
    });

    await expect(
      verifyAndConsumeApprovalRecord({
        id,
        propertyAlias: 'otra-propiedad',
        action: 'publish',
        containerVersionId: 'v1',
      })
    ).rejects.toThrow(/no corresponde a la propiedad/);
  });

  it('rechaza si la acción no coincide (aprobado para publish, se pide rollback)', async () => {
    const { id } = await createApprovalRecord({
      propertyAlias: 'demo',
      action: 'publish',
      containerVersionId: 'v1',
      approvedBy: 'maria@ejemplo.com',
    });

    await expect(
      verifyAndConsumeApprovalRecord({ id, propertyAlias: 'demo', action: 'rollback', containerVersionId: 'v1' })
    ).rejects.toThrow(/no para "rollback"/);
  });

  it('rechaza si la versión no coincide', async () => {
    const { id } = await createApprovalRecord({
      propertyAlias: 'demo',
      action: 'publish',
      containerVersionId: 'v1',
      approvedBy: 'maria@ejemplo.com',
    });

    await expect(
      verifyAndConsumeApprovalRecord({ id, propertyAlias: 'demo', action: 'publish', containerVersionId: 'v2' })
    ).rejects.toThrow(/no para "v2"/);
  });

  it('rechaza un approvalRecordId inexistente — nunca confía en un parámetro suelto', async () => {
    await expect(
      verifyAndConsumeApprovalRecord({
        id: 'no-existe',
        propertyAlias: 'demo',
        action: 'publish',
        containerVersionId: 'v1',
      })
    ).rejects.toThrow(/desconocido/);
  });

  async function createAgedRecord(ageMs: number) {
    const { id } = await createApprovalRecord({
      propertyAlias: 'demo',
      action: 'publish',
      containerVersionId: 'v1',
      approvedBy: 'maria@ejemplo.com',
    });
    await db
      .update(approvalRecords)
      .set({ approvedAt: new Date(Date.now() - ageMs) })
      .where(eq(approvalRecords.id, id));
    return id;
  }
  const consume = (id: string) =>
    verifyAndConsumeApprovalRecord({ id, propertyAlias: 'demo', action: 'publish', containerVersionId: 'v1' });

  it('rechaza una aprobación vencida y no la marca como usada', async () => {
    const id = await createAgedRecord(APPROVAL_RECORD_TTL_MS + 5_000);

    await expect(consume(id)).rejects.toThrow(/venció/);
    expect((await getApprovalRecord(id)).usedAt).toBeNull();
  });

  it('acepta una aprobación todavía vigente', async () => {
    const id = await createAgedRecord(APPROVAL_RECORD_TTL_MS - 10_000);
    await expect(consume(id)).resolves.toMatchObject({ id });
  });

  it('rechaza una aprobación fechada en el futuro (falla cerrado)', async () => {
    const id = await createAgedRecord(-10 * 60 * 1000);
    await expect(consume(id)).rejects.toThrow(/venció/);
  });

  it('una aprobación liberada se puede volver a consumir, pero sigue venciendo', async () => {
    const id = await createAgedRecord(0);
    await consume(id);
    await releaseApprovalRecord(id);
    await expect(consume(id)).resolves.toMatchObject({ id });

    await releaseApprovalRecord(id);
    await db
      .update(approvalRecords)
      .set({ approvedAt: new Date(Date.now() - APPROVAL_RECORD_TTL_MS - 5_000) })
      .where(eq(approvalRecords.id, id));
    await expect(consume(id)).rejects.toThrow(/venció/);
  });

  it('2 consumos concurrentes del MISMO approvalRecordId: solo uno tiene éxito, nunca los dos (regresión de la race condition)', async () => {
    const { id } = await createApprovalRecord({
      propertyAlias: 'demo',
      action: 'publish',
      containerVersionId: 'v1',
      approvedBy: 'maria@ejemplo.com',
    });

    const attempt = () =>
      verifyAndConsumeApprovalRecord({ id, propertyAlias: 'demo', action: 'publish', containerVersionId: 'v1' });
    const results = await Promise.allSettled([attempt(), attempt()]);

    const fulfilled = results.filter((result) => result.status === 'fulfilled');
    const rejected = results.filter((result) => result.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect((rejected[0] as PromiseRejectedResult).reason).toMatchObject({
      message: expect.stringMatching(/ya se usó/),
    });
  });
});
