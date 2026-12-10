import { Hono, type Context } from 'hono';
import { ACTIVE_CALLER_SQL } from '../auth/middleware.js';
import type { Env } from '../env.js';
import { auditIfChanged, jsonBody, nowSeconds, requireOwner, ServiceError, sha256Hex } from '../http.js';

/** Documentos compartidos con versión optimista, operaciones idempotentes y cursor. */
export const syncRoutes = new Hono<Env>();

const MAX_DOCUMENT_BYTES = 256 * 1024;
const PAGE_SIZE = 100;
const MAX_PAGE_CHARACTERS = 1024 * 1024;
const SYNC_COLLECTIONS = new Set(['settings', 'pending-items', 'event-contracts', 'alerts', 'catalog']);

type DocumentRow = {
  id: string; version: number; payload: string; updatedAt: number; updatedBy: string; deletedAt: number | null;
};

const DOCUMENT_COLUMNS = `d.record_id AS id, d.version, d.payload, d.updated_at AS updatedAt,
  d.updated_by AS updatedBy, d.deleted_at AS deletedAt`;

function present(row: DocumentRow) {
  return {
    id: row.id,
    version: row.version,
    record: row.deletedAt === null ? (JSON.parse(row.payload) as unknown) : null,
    deleted: row.deletedAt !== null,
    updatedAt: row.updatedAt,
    updatedBy: row.updatedBy,
  };
}

function collectionOf(context: Context<Env>): string {
  const collection = context.req.param('collection') ?? '';
  if (!SYNC_COLLECTIONS.has(collection)) throw new ServiceError('invalid_collection', 400);
  return collection;
}

function recordIdOf(context: Context<Env>): string {
  const recordId = context.req.param('recordId') ?? '';
  if (!/^[A-Za-z0-9._:-]{1,128}$/.test(recordId)) throw new ServiceError('invalid_record', 400);
  return recordId;
}

/** La configuración del espacio solo la cambia quien organiza. */
function requireWriter(context: Context<Env>, collection: string) {
  if (collection === 'settings') requireOwner(context.get('caller'));
}

function operationIdOf(value: unknown): string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9-]{1,128}$/.test(value)) throw new ServiceError('invalid_operation', 400);
  return value;
}

function versionOf(value: unknown, minimum: number): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < minimum || value >= Number.MAX_SAFE_INTEGER) {
    throw new ServiceError('invalid_version', 400);
  }
  return value;
}

/** Explica por qué no se aplicó: reintento ya confirmado, identificador repetido o conflicto. */
async function notApplied(context: Context<Env>, collection: string, recordId: string, operationId: string, requestHash: string) {
  const db = context.env.DB;
  const prior = await db.prepare(`SELECT request_hash AS requestHash, result_version AS version, updated_at AS updatedAt
    FROM sync_operations WHERE member_id = ? AND operation_id = ?`)
    .bind(context.get('caller').memberId, operationId).first<{ requestHash: string; version: number; updatedAt: number }>();
  if (prior) {
    if (prior.requestHash !== requestHash) throw new ServiceError('operation_id_reused', 409);
    return context.json({ version: prior.version, updatedAt: prior.updatedAt });
  }
  const current = await db.prepare('SELECT version FROM shared_documents WHERE collection = ? AND record_id = ?')
    .bind(collection, recordId).first<{ version: number }>();
  return context.json({ error: 'sync_conflict', currentVersion: current?.version ?? 0 }, 409);
}

function operationStatement(db: D1Database, memberId: string, operationId: string, requestHash: string, version: number, now: number) {
  return db.prepare(`INSERT INTO sync_operations (member_id, operation_id, request_hash, result_version, updated_at)
    SELECT ?, ?, ?, ?, ? WHERE changes() > 0`).bind(memberId, operationId, requestHash, version, now);
}

syncRoutes.get('/v1/sync/:collection', async (context) => {
  const collection = collectionOf(context);
  const cursor = context.req.query('after') ?? '0';
  if (!/^(0|[1-9][0-9]{0,14})$/.test(cursor)) throw new ServiceError('invalid_cursor', 400);
  const rows = await context.env.DB.prepare(`SELECT c.sequence, ${DOCUMENT_COLUMNS}
    FROM sync_changes c JOIN shared_documents d ON d.collection = c.collection AND d.record_id = c.record_id
    WHERE c.collection = ? AND c.sequence > ? ORDER BY c.sequence LIMIT ${PAGE_SIZE + 1}`)
    .bind(collection, Number(cursor)).all<DocumentRow & { sequence: number }>();
  const results = rows.results ?? [];
  // También se limita por tamaño para que el equipo pueda recibir la página.
  const page: typeof results = [];
  let size = 0;
  for (const row of results.slice(0, PAGE_SIZE)) {
    size += row.payload.length;
    if (page.length && size > MAX_PAGE_CHARACTERS) break;
    page.push(row);
  }
  const last = page[page.length - 1];
  return context.json({ records: page.map(present), next: last ? String(last.sequence) : cursor, hasMore: results.length > page.length });
});

syncRoutes.get('/v1/sync/:collection/:recordId', async (context) => {
  const collection = collectionOf(context);
  const row = await context.env.DB.prepare(`SELECT ${DOCUMENT_COLUMNS} FROM shared_documents d
    WHERE d.collection = ? AND d.record_id = ?`).bind(collection, recordIdOf(context)).first<DocumentRow>();
  return context.json(row ? present(row) : { record: null, version: 0 });
});

syncRoutes.put('/v1/sync/:collection/:recordId', async (context) => {
  const collection = collectionOf(context);
  const recordId = recordIdOf(context);
  requireWriter(context, collection);
  const body = jsonBody(context);
  const operationId = operationIdOf(body.operationId);
  const expectedVersion = versionOf(body.expectedVersion, 0);
  // `null` se reserva para «no existe» o «eliminado»: un documento vivo siempre tiene contenido.
  if (body.record === undefined || body.record === null) throw new ServiceError('invalid_record', 400);
  const payload = JSON.stringify(body.record);
  if (new TextEncoder().encode(payload).byteLength > MAX_DOCUMENT_BYTES) throw new ServiceError('request_too_large', 413);

  const db = context.env.DB;
  const caller = context.get('caller');
  const now = nowSeconds();
  const version = expectedVersion + 1;
  const requestHash = await sha256Hex(JSON.stringify(['put', collection, recordId, expectedVersion, payload]));
  const results = await db.batch([
    db.prepare(`INSERT INTO shared_documents (collection, record_id, version, payload, updated_at, updated_by, deleted_at)
      SELECT ?, ?, ?, ?, ?, ?, NULL
      WHERE ${ACTIVE_CALLER_SQL}
        AND NOT EXISTS (SELECT 1 FROM sync_operations WHERE member_id = ? AND operation_id = ?)
        AND (? = 0 OR EXISTS (SELECT 1 FROM shared_documents WHERE collection = ? AND record_id = ? AND version = ?))
      ON CONFLICT(collection, record_id) DO UPDATE SET version = excluded.version, payload = excluded.payload,
        updated_at = excluded.updated_at, updated_by = excluded.updated_by, deleted_at = NULL
      WHERE shared_documents.version = ?`)
      .bind(collection, recordId, version, payload, now, caller.memberId, caller.memberId, caller.deviceId,
        caller.memberId, operationId, expectedVersion, collection, recordId, expectedVersion, expectedVersion),
    auditIfChanged(db, caller, 'document.updated', { collection, recordId, version }, now),
    operationStatement(db, caller.memberId, operationId, requestHash, version, now),
  ]);
  if (!results[0]?.meta.changes) return notApplied(context, collection, recordId, operationId, requestHash);
  return context.json({ version, updatedAt: now });
});

syncRoutes.delete('/v1/sync/:collection/:recordId', async (context) => {
  const collection = collectionOf(context);
  const recordId = recordIdOf(context);
  requireWriter(context, collection);
  const operationId = operationIdOf(context.req.query('operationId'));
  const expectedVersion = versionOf(Number(context.req.query('expectedVersion')), 1);

  const db = context.env.DB;
  const caller = context.get('caller');
  const now = nowSeconds();
  const version = expectedVersion + 1;
  const requestHash = await sha256Hex(JSON.stringify(['delete', collection, recordId, expectedVersion]));
  const results = await db.batch([
    db.prepare(`UPDATE shared_documents SET version = ?, deleted_at = ?, updated_at = ?, updated_by = ?
      WHERE collection = ? AND record_id = ? AND version = ? AND deleted_at IS NULL AND ${ACTIVE_CALLER_SQL}
        AND NOT EXISTS (SELECT 1 FROM sync_operations WHERE member_id = ? AND operation_id = ?)`)
      .bind(version, now, now, caller.memberId, collection, recordId, expectedVersion, caller.memberId, caller.deviceId,
        caller.memberId, operationId),
    auditIfChanged(db, caller, 'document.deleted', { collection, recordId, version }, now),
    operationStatement(db, caller.memberId, operationId, requestHash, version, now),
  ]);
  if (!results[0]?.meta.changes) return notApplied(context, collection, recordId, operationId, requestHash);
  return context.json({ version, updatedAt: now });
});
