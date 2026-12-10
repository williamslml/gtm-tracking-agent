import { Hono } from 'hono';
import type { Env } from '../env.js';
import { appliedSchemaVersion, SCHEMA_VERSION, WORKER_VERSION } from './version.js';

/**
 * Identificación pública del espacio: `GET /gtm-agent-space`.
 *
 * Es la única ruta fuera de `/v1/*` que informa algo del espacio, y solo expone lo
 * que no es secreto ni personal: la marca de GTM Tracking Agent, versiones y el estado de
 * creación. Nunca devuelve el nombre del espacio, el correo de quien organiza ni
 * su hash (`owner_email_hash` queda para quien tiene la sesión de Cloudflare de la
 * cuenta y lee la base directamente). Sirve para que la aplicación reconozca un
 * servicio de GTM Tracking Agent antes de tener un dispositivo registrado. No cambia nada.
 */
export const spaceMetaRoutes = new Hono<Env>();

export const SPACE_MARKER = 'gtm-agent-space';
export const SPACE_PROTOCOL = 1;

spaceMetaRoutes.get('/gtm-agent-space', async (context) => {
  const db = context.env.DB;
  // Una base sin la migración de la marca (espacio anterior) responde igual, sin estado.
  const meta = await db.prepare('SELECT space_id AS spaceId, state, step FROM gtm_agent_space_meta WHERE id = 1')
    .first<{ spaceId: string; state: string; step: string }>().catch(() => null);
  const bootstrapped = !!(await db.prepare('SELECT 1 FROM space WHERE id = 1').first().catch(() => null));
  return context.json({
    marker: SPACE_MARKER,
    protocol: SPACE_PROTOCOL,
    spaceId: meta?.spaceId ?? null,
    // Con el alta hecha el espacio está listo, diga lo que diga la fila.
    state: bootstrapped ? 'ready' : meta?.state ?? 'unknown',
    step: meta?.step ?? null,
    bootstrapped,
    workerVersion: WORKER_VERSION,
    schemaVersion: SCHEMA_VERSION,
    appliedSchemaVersion: await appliedSchemaVersion(db),
  });
});
