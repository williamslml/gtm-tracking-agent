import { Hono } from 'hono';
import type { Env } from '../env.js';
import { auditIfChanged, jsonBody, nowSeconds, requireOwner, ServiceError } from '../http.js';

/**
 * Dónde vive el espacio en Cloudflare (`0006_space_location.sql`): cuenta,
 * Worker y base D1. Lo guarda el escritorio de quien organiza al crear o al
 * actualizar el espacio, y lo lee para actualizarlo desde otro computador.
 *
 * Nada de esto es secreto ni alcanza para publicar: hace falta además una
 * sesión de Wrangler con acceso a esa cuenta. Igual, solo quien organiza lo
 * lee y lo escribe. Nunca se guardan tokens, `PASSWORD_PEPPER` ni el secreto
 * de alta.
 */
export const locationRoutes = new Hono<Env>();

const CLOUDFLARE_ACCOUNT = /^[a-f0-9]{32}$/;
// `relay-` es el prefijo de los espacios creados con el nombre anterior.
const RESOURCE = /^(?:gtm-agent|relay)-[a-z0-9-]{1,40}$/;
const DATABASE_ID = /^[a-f0-9-]{20,64}$/;

export interface SpaceLocation {
  cloudflareAccountId: string;
  workerName: string;
  databaseName: string;
  databaseId: string;
}

function field(value: unknown, pattern: RegExp): string {
  const text = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (!pattern.test(text)) throw new ServiceError('invalid_location', 400);
  return text;
}

/**
 * En `*.workers.dev` el nombre del Worker es el primer tramo del dominio: si no
 * coincide, la ubicación es de otro Worker y se rechaza.
 */
export function workerNameMatchesHost(workerName: string, hostname: string): boolean {
  const host = hostname.toLowerCase();
  if (!host.endsWith('.workers.dev')) return true;
  return host.startsWith(`${workerName}.`);
}

locationRoutes.get('/v1/space/location', async (context) => {
  requireOwner(context.get('caller'));
  const row = await context.env.DB.prepare(`SELECT cloudflare_account_id AS cloudflareAccountId, worker_name AS workerName,
      database_name AS databaseName, database_id AS databaseId, updated_at AS updatedAt FROM space_location WHERE id = 1`)
    .first<SpaceLocation & { updatedAt: number }>();
  return context.json({ location: row ?? null });
});

locationRoutes.put('/v1/space/location', async (context) => {
  const caller = context.get('caller');
  requireOwner(caller);
  const body = jsonBody(context);
  const location: SpaceLocation = {
    cloudflareAccountId: field(body.cloudflareAccountId, CLOUDFLARE_ACCOUNT),
    workerName: field(body.workerName, RESOURCE),
    databaseName: field(body.databaseName, RESOURCE),
    databaseId: field(body.databaseId, DATABASE_ID),
  };
  if (!workerNameMatchesHost(location.workerName, new URL(context.req.url).hostname)) {
    throw new ServiceError('location_mismatch', 400);
  }
  const now = nowSeconds();
  const db = context.env.DB;
  await db.batch([
    db.prepare(`INSERT INTO space_location (id, cloudflare_account_id, worker_name, database_name, database_id, updated_at, updated_by)
        VALUES (1, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET cloudflare_account_id = excluded.cloudflare_account_id, worker_name = excluded.worker_name,
          database_name = excluded.database_name, database_id = excluded.database_id, updated_at = excluded.updated_at,
          updated_by = excluded.updated_by
        WHERE space_location.cloudflare_account_id IS NOT excluded.cloudflare_account_id
          OR space_location.worker_name IS NOT excluded.worker_name
          OR space_location.database_name IS NOT excluded.database_name
          OR space_location.database_id IS NOT excluded.database_id`)
      .bind(location.cloudflareAccountId, location.workerName, location.databaseName, location.databaseId, now, caller.memberId),
    auditIfChanged(db, { memberId: caller.memberId, deviceId: caller.deviceId }, 'space.location_saved', {
      workerName: location.workerName, databaseName: location.databaseName,
    }, now),
  ]);
  return context.json({ location });
});
