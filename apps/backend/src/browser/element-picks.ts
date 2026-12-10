/**
 * Selección visual asistida (ver ARCHITECTURE.md, junto a QA manual) — el
 * token de un solo uso detrás del botón "Abrir selector en el sitio". Ver
 * comentario de la tabla en db/schema.ts para el porqué de cada columna.
 *
 * `createElementPick` la llama la tool MCP `browser_request_manual_pick`
 * (mcp/tools/browser.tools.ts) cuando `browser_find_element`/Preview 1
 * devuelven bloqueados. `getElementPick` la usa el polling autenticado del
 * propio frontend (`GET /api/element-picks/:id`). `consumeElementPick` la
 * usa la ruta SIN sesión que recibe el envío del panel del SDK
 * (`POST /api/element-picks/:id`, browser/element-pick-routes.ts) — el
 * token en sí es la única autorización de ese request.
 */
import { randomUUID } from 'node:crypto';
import { and, eq, gt } from 'drizzle-orm';
import { db } from '../db/client.js';
import { elementPicks } from '../db/schema.js';
import { AppError } from '../lib/errors.js';
import { childLogger } from '../lib/logger.js';
import { APP_PUBLIC_URL } from '../config/app.js';
import { encodeSignedEnvelope, isDesktopQaSigning, type PickLinkPayload } from './qa-links.js';
import { fetchSpacePick, qaSpaceOriginFor } from './qa-space.js';

const log = childLogger('browser.element-picks');

/** Pedido explícito: 10 minutos, vencido server-side sin importar si la pestaña sigue abierta. */
const PICK_TTL_MS = 10 * 60 * 1000;

export type TriggerType = 'click' | 'view' | 'form-submit' | 'storage-change' | 'network' | 'postmessage';
export type PickPurpose = 'discover' | 'validate';

export interface ElementPickRecord {
  id: string;
  propertyAlias: string;
  baseUrl: string;
  triggerType: TriggerType;
  purpose: PickPurpose;
  draftEventConfig: Record<string, unknown> | null;
  status: 'pending' | 'fulfilled';
  result: unknown;
  screenshot: string | null;
  requestedBy: string;
  createdAt: Date;
  expiresAt: Date;
  fulfilledAt: Date | null;
}

export async function createElementPick(input: {
  propertyAlias: string;
  baseUrl: string;
  triggerType: TriggerType;
  purpose: PickPurpose;
  draftEventConfig?: Record<string, unknown>;
  requestedBy: string;
}): Promise<{ id: string; link: string }> {
  if (input.purpose === 'validate' && !input.draftEventConfig) {
    throw new AppError('VALIDATION_ERROR', 'draftEventConfig es obligatorio cuando purpose es "validate"');
  }
  // En escritorio el panel del SDK manda la selección al Worker del espacio de la propiedad (`qa-space.ts`), no a
  // este backend: sin espacio asociado no hay a dónde enviarla.
  const desktop = isDesktopQaSigning();
  if (desktop) {
    await qaSpaceOriginFor(input.propertyAlias);
  } else if (!APP_PUBLIC_URL) {
    throw new AppError(
      'CONFIG_ERROR',
      'APP_PUBLIC_URL todavía no está configurada, así que no se puede armar el link de selección visual asistida.'
    );
  }

  const id = randomUUID();
  const now = new Date();
  await db.insert(elementPicks).values({
    id,
    propertyAlias: input.propertyAlias,
    baseUrl: input.baseUrl,
    triggerType: input.triggerType,
    purpose: input.purpose,
    draftEventConfig: input.draftEventConfig ?? null,
    status: 'pending',
    result: null,
    requestedBy: input.requestedBy,
    createdAt: now,
    expiresAt: new Date(now.getTime() + PICK_TTL_MS),
    fulfilledAt: null,
  });

  // El link viaja FIRMADO (`{ p, s }`, mismo mecanismo que el link de QA
  // manual — ver browser/qa-links.ts): sin firma, cualquiera que armara el
  // base64 a mano podía abrir el panel en el sitio de un cliente, registrar
  // un `draftEventConfig` arbitrario y disparar la captura de evidencia.
  // `tracker-qa.js` valida la firma contra el backend ANTES de montar el
  // panel.
  const payload: PickLinkPayload & Record<string, unknown> = {
    id,
    triggerType: input.triggerType,
    purpose: input.purpose,
    draftEventConfig: input.draftEventConfig ?? null,
    // El SDK ya no usa este campo (arma el destino contra su propio backend,
    // inyectado en el build, o contra el Worker del que se cargó) — se
    // mantiene solo por compatibilidad con versiones cacheadas del SDK que
    // todavía lo leen. En escritorio no hay una ruta pública de este backend.
    ...(desktop || !APP_PUBLIC_URL ? {} : { submitUrl: new URL(`/api/element-picks/${id}`, APP_PUBLIC_URL).toString() }),
    exp: new Date(now.getTime() + PICK_TTL_MS).getTime(),
  };
  const link = new URL(input.baseUrl);
  link.searchParams.set(
    'tracker_pick',
    encodeSignedEnvelope(payload, ['id', 'triggerType', 'purpose', 'draftEventConfig', 'submitUrl'])
  );

  log.info(
    { pickId: id, propertyAlias: input.propertyAlias, triggerType: input.triggerType, purpose: input.purpose },
    'selección visual asistida solicitada'
  );
  return { id, link: link.toString() };
}

export async function getElementPick(id: string): Promise<ElementPickRecord> {
  const [row] = await db.select().from(elementPicks).where(eq(elementPicks.id, id));
  if (!row) {
    throw new AppError('VALIDATION_ERROR', `Selección desconocida: "${id}"`);
  }
  return row as ElementPickRecord;
}

/**
 * En escritorio la selección llega al Worker del espacio, no acá: mientras siga pendiente y sin vencer, se consulta
 * allí (firmado con la clave de este equipo) y, si ya llegó, se consume con `consumeElementPick` igual que el envío
 * directo de la web. Un fallo del espacio no es un error para quien hace polling: la selección sigue pendiente.
 * Fuera de escritorio devuelve el registro tal cual.
 */
export async function syncElementPickFromSpace(pick: ElementPickRecord): Promise<ElementPickRecord> {
  if (!isDesktopQaSigning() || pick.status !== 'pending' || pick.expiresAt.getTime() <= Date.now()) return pick;
  try {
    const origin = await qaSpaceOriginFor(pick.propertyAlias);
    const remote = await fetchSpacePick(origin, pick.id);
    if (remote.status !== 'fulfilled') return pick;
    await consumeElementPick(pick.id, remote.result, remote.screenshot ?? undefined);
    return await getElementPick(pick.id);
  } catch (error) {
    log.warn(
      { pickId: pick.id, code: error instanceof AppError ? error.code : 'UNKNOWN' },
      'no se pudo consultar la selección visual en el espacio'
    );
    return pick;
  }
}

/**
 * Consumo atómico — mismo patrón que `verifyAndConsumeApprovalRecord`
 * (`approval/store.ts`): la condición de "sigue pendiente y no venció" va
 * DENTRO del UPDATE (`WHERE`), nunca en un SELECT previo seguido de un
 * UPDATE separado — dos envíos concurrentes del mismo token (dos pestañas,
 * un doble submit) no pueden marcarlo `fulfilled` dos veces. Devuelve
 * `false` (nunca lanza) si perdió la carrera o ya venció — el caller (la
 * ruta HTTP) decide qué código de estado corresponde.
 */
export async function consumeElementPick(id: string, result: unknown, screenshot?: string): Promise<boolean> {
  const now = new Date();
  const [claimed] = await db
    .update(elementPicks)
    .set({ status: 'fulfilled', result, screenshot: screenshot ?? null, fulfilledAt: now })
    .where(and(eq(elementPicks.id, id), eq(elementPicks.status, 'pending'), gt(elementPicks.expiresAt, now)))
    .returning();

  // Mismo criterio que el log de creación de más arriba — para poder medir
  // tasa de completado (fulfilled vs. lo que quedó en pending) sin tabla de
  // analytics nueva, ver DATABASE.md. Sin distinguir vencido/ya-usado/
  // desconocido acá: eso exigiría una consulta extra, y no hace falta para
  // esa métrica.
  if (claimed !== undefined) {
    log.info({ pickId: id }, 'selección visual asistida resuelta');
  } else {
    log.warn({ pickId: id }, 'intento de consumir una selección visual asistida ya resuelta, vencida o inexistente');
  }

  return claimed !== undefined;
}
