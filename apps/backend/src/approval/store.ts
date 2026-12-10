/**
 * Registro de aprobaciones humanas — la fuente de verdad que
 * gtm_publish_version y gtm_rollback_to_version verifican server-side
 * antes de ejecutar. Ver SECURITY.md (regla no negociable) y CLAUDE.md.
 *
 * `approval_records` no está documentada en DATABASE.md (gap real del
 * diseño original) — se define acá, ver src/db/schema.ts.
 *
 * Un approvalRecordId es de un solo uso: `verifyAndConsumeApprovalRecord` lo
 * marca consumido y rechaza cualquier intento de reutilizarlo, aunque sea para
 * la misma versión y propiedad. Además vence a los
 * `APPROVAL_RECORD_TTL_MS` de creado. La única forma de "devolverlo" es
 * `releaseApprovalRecord`, reservada al caso en que GTM claramente no publicó.
 */
import { randomUUID } from 'node:crypto';
import { and, eq, gte, isNull } from 'drizzle-orm';
import { db } from '../db/client.js';
import { approvalRecords } from '../db/schema.js';
import { AppError } from '../lib/errors.js';
import { childLogger } from '../lib/logger.js';

const log = childLogger('approval.store');

export type ApprovalAction = 'publish' | 'rollback';

/**
 * Vida de una aprobación. El registro se crea y se consume en el mismo request,
 * así que 5 minutos sobran. A propósito no es configurable por entorno.
 */
export const APPROVAL_RECORD_TTL_MS = 5 * 60 * 1000;
/** Tolerancia ante un reloj que retrocede: una fecha más adelante se rechaza. */
const APPROVAL_CLOCK_SKEW_MS = 60 * 1000;

export interface ApprovalRecord {
  id: string;
  propertyAlias: string;
  action: ApprovalAction;
  containerVersionId: string;
  approvedBy: string;
  approvedAt: Date;
  usedAt: Date | null;
}

/**
 * Crea el registro a partir de una acción humana real (clic autenticado en
 * el panel de aprobación) — nunca a partir de una llamada de herramienta
 * del modelo de IA. Lo llama únicamente la capa HTTP (src/approval/routes.ts,
 * src/rollback/routes.ts), nunca el servidor MCP.
 */
export async function createApprovalRecord(input: {
  propertyAlias: string;
  action: ApprovalAction;
  containerVersionId: string;
  approvedBy: string;
}): Promise<{ id: string }> {
  const id = randomUUID();
  await db.insert(approvalRecords).values({
    id,
    propertyAlias: input.propertyAlias,
    action: input.action,
    containerVersionId: input.containerVersionId,
    approvedBy: input.approvedBy,
    approvedAt: new Date(),
    usedAt: null,
  });
  log.info(
    { approvalRecordId: id, propertyAlias: input.propertyAlias, action: input.action },
    'aprobación humana registrada'
  );
  return { id };
}

export async function getApprovalRecord(id: string): Promise<ApprovalRecord> {
  const [row] = await db.select().from(approvalRecords).where(eq(approvalRecords.id, id));
  if (!row) {
    throw new AppError('VALIDATION_ERROR', `approvalRecordId desconocido: "${id}"`);
  }
  return row as ApprovalRecord;
}

/**
 * El único punto de verificación real de la regla no negociable. Rechaza
 * (lanza AppError, no ejecuta nada) si: el registro no existe, ya fue
 * usado, no corresponde a esta propiedad, no corresponde a esta acción
 * (publish vs. rollback), o no corresponde a esta versión exacta.
 *
 * El "consumo" (marcar `usedAt`) es un UPDATE atómico con `usedAt IS NULL`
 * en el WHERE — no un SELECT seguido de un UPDATE separado (bug real
 * encontrado en auditoría: dos requests concurrentes con el MISMO
 * approvalRecordId, ej. doble click o un reintento de red, podían pasar
 * ambos el chequeo de `usedAt` antes de que cualquiera lo marcara usado,
 * permitiendo publicar/revertir dos veces con una sola aprobación humana).
 * Si el UPDATE atómico no afecta ninguna fila, perdió la carrera contra otro
 * consumo — se rechaza igual que "ya fue usado", sin ejecutar nada.
 */
export async function verifyAndConsumeApprovalRecord(input: {
  id: string;
  propertyAlias: string;
  action: ApprovalAction;
  containerVersionId: string;
}): Promise<ApprovalRecord> {
  const record = await getApprovalRecord(input.id);

  if (record.usedAt) {
    throw new AppError(
      'VALIDATION_ERROR',
      `approvalRecordId "${input.id}" ya se usó y no sirve para otra publicación.`
    );
  }
  if (record.propertyAlias !== input.propertyAlias) {
    throw new AppError(
      'VALIDATION_ERROR',
      `approvalRecordId "${input.id}" no corresponde a la propiedad "${input.propertyAlias}"`
    );
  }
  if (record.action !== input.action) {
    throw new AppError(
      'VALIDATION_ERROR',
      `approvalRecordId "${input.id}" fue aprobado para "${record.action}", no para "${input.action}"`
    );
  }
  if (record.containerVersionId !== input.containerVersionId) {
    throw new AppError(
      'VALIDATION_ERROR',
      `approvalRecordId "${input.id}" fue aprobado para la versión "${record.containerVersionId}", no para "${input.containerVersionId}"`
    );
  }

  // Falla cerrado: una fecha ilegible o en el futuro cuenta como vencida.
  const age = Date.now() - record.approvedAt.getTime();
  if (!(age <= APPROVAL_RECORD_TTL_MS && age >= -APPROVAL_CLOCK_SKEW_MS)) {
    throw new AppError('VALIDATION_ERROR', `approvalRecordId "${input.id}" venció. Hace falta una nueva aprobación.`);
  }

  const [claimed] = await db
    .update(approvalRecords)
    .set({ usedAt: new Date() })
    .where(
      and(
        eq(approvalRecords.id, input.id),
        isNull(approvalRecords.usedAt),
        gte(approvalRecords.approvedAt, new Date(Date.now() - APPROVAL_RECORD_TTL_MS)),
        eq(approvalRecords.propertyAlias, input.propertyAlias),
        eq(approvalRecords.action, input.action),
        eq(approvalRecords.containerVersionId, input.containerVersionId)
      )
    )
    .returning();

  if (!claimed) {
    throw new AppError(
      'VALIDATION_ERROR',
      `approvalRecordId "${input.id}" ya se usó y no sirve para otra publicación.`
    );
  }

  log.info(
    { approvalRecordId: input.id, propertyAlias: input.propertyAlias, action: input.action },
    'approvalRecordId verificado y consumido'
  );
  return claimed as ApprovalRecord;
}

/**
 * Devuelve a "sin usar" un registro consumido cuando GTM claramente NO publicó
 * (ver `isClearlyNotPublished`, approval/publish-outcome.ts). No renueva la
 * vigencia: el TTL sigue contando desde la aprobación humana original.
 */
export async function releaseApprovalRecord(id: string): Promise<void> {
  await db.update(approvalRecords).set({ usedAt: null }).where(eq(approvalRecords.id, id));
  log.warn({ approvalRecordId: id }, 'aprobación liberada: GTM no publicó nada');
}
