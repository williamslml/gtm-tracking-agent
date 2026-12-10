/**
 * Enforcement por rol de propiedad (M3, plan de multitenancy). El gate de
 * sesión (session-auth.ts) ya corre en el onRequest hook de src/server.ts
 * para todo /api/* — esto es la capa siguiente: no solo "hay sesión", sino
 * "esta sesión puede hacer ESTO en ESTA propiedad".
 *
 * Refuerza, no reemplaza, la regla no negociable de CLAUDE.md:
 * gtm_publish_version/gtm_rollback_to_version siguen verificando
 * approvalRecordId server-side exactamente igual (ver src/approval/store.ts)
 * — esto además exige que quien genera ese approvalRecordId tenga rol
 * approver+ sobre esa propiedad puntual.
 */
import type { FastifyRequest } from 'fastify';
import { and, eq } from 'drizzle-orm';
import { requireSession, type AuthenticatedSession } from './session-auth.js';
import { getPropertyRole, PROPERTY_ROLE_RANK, type PropertyRole } from '../access/property-access.js';
import { db } from '../db/client.js';
import { member } from '../db/schema.js';
import { AppError } from './errors.js';

/**
 * Lanza AppError('UNAUTHORIZED', ...) si la sesión no tiene rol `minRole`+
 * sobre `propertyAlias` EN LA ORGANIZACIÓN ACTIVA — `getPropertyRole` exige
 * `organizationId` a propósito (gap real cerrado en esta auditoría: sin
 * esto, un `property_access` legítimo de OTRA organización del usuario
 * alcanzaba para pasar este gate con la organización activa equivocada).
 */
/** Quién puede hacer cada acción, dicho como lo lee la persona. */
const ROLE_REQUIREMENT: Record<PropertyRole, string> = {
  viewer: 'lector, editor, aprobador o administrador',
  editor: 'editor, aprobador o administrador',
  approver: 'aprobador o administrador',
  admin: 'administrador',
};

export async function authorize(
  request: FastifyRequest,
  propertyAlias: string,
  minRole: PropertyRole
): Promise<AuthenticatedSession> {
  const session = await requireSession(request);
  const role = await getPropertyRole(propertyAlias, session.userId, session.activeOrganizationId);
  if (!role || PROPERTY_ROLE_RANK[role] < PROPERTY_ROLE_RANK[minRole]) {
    throw new AppError(
      'UNAUTHORIZED',
      `No tienes permiso suficiente sobre "${propertyAlias}". Necesitas ser ${ROLE_REQUIREMENT[minRole]}.`
    );
  }
  return session;
}

/**
 * Para acciones administrativas de infraestructura (crear contenedores GTM
 * nuevos, src/gtm/container-routes.ts) que no tienen propertyAlias sobre el
 * cual aplicar el RBAC por propiedad de `authorize()` — exige rol `owner` o
 * `admin` de la organización activa (tabla `member` de Better Auth, no
 * `property_access`). Ver ARCHITECTURE.md sección 12.1 para el porqué de
 * esta separación.
 */
export async function requireOrgAdmin(request: FastifyRequest): Promise<AuthenticatedSession> {
  const session = await requireSession(request);
  if (!session.activeOrganizationId) {
    throw new AppError('UNAUTHORIZED', 'Elige una organización activa antes de esta acción.');
  }
  const [row] = await db
    .select({ role: member.role })
    .from(member)
    .where(and(eq(member.organizationId, session.activeOrganizationId), eq(member.userId, session.userId)));
  if (!row || (row.role !== 'owner' && row.role !== 'admin')) {
    throw new AppError('UNAUTHORIZED', 'Necesitas ser administrador o propietario de la organización para esta acción.');
  }
  return session;
}

/**
 * Igual que `requireOrgOwner`, pero para una organización explícita (no
 * necesariamente la activa de la sesión) — pedido explícito: "debe poder
 * eliminarse sin tenerla activa igual" (el popup de detalles del selector
 * puede abrirse para cualquier organización de la lista, no solo la
 * seleccionada). La verificación sigue siendo server-side contra `member`,
 * nunca confía en que el caller ya validó el rol.
 */
export async function requireOwnerOfOrganization(
  request: FastifyRequest,
  organizationId: string
): Promise<AuthenticatedSession> {
  const session = await requireSession(request);
  const [row] = await db
    .select({ role: member.role })
    .from(member)
    .where(and(eq(member.organizationId, organizationId), eq(member.userId, session.userId)));
  if (!row || row.role !== 'owner') {
    throw new AppError('UNAUTHORIZED', 'Necesitas ser propietario de la organización para esta acción.');
  }
  return session;
}

/** Cualquier rol alcanza (viewer del dato) — para lecturas sobre una organización explícita que no depende de cuál esté activa. */
export async function requireMemberOfOrganization(
  request: FastifyRequest,
  organizationId: string
): Promise<AuthenticatedSession> {
  const session = await requireSession(request);
  const [row] = await db
    .select({ role: member.role })
    .from(member)
    .where(and(eq(member.organizationId, organizationId), eq(member.userId, session.userId)));
  if (!row) {
    throw new AppError('UNAUTHORIZED', 'No eres integrante de esta organización.');
  }
  return session;
}

/** Para rutas per-usuario (preferencias, config de modelo) — nadie puede leer/escribir los datos de otro usuario a través de la URL. */
export async function requireSelf(request: FastifyRequest, userId: string): Promise<AuthenticatedSession> {
  const session = await requireSession(request);
  if (session.userId !== userId) {
    throw new AppError('UNAUTHORIZED', 'No puedes acceder a los datos de otro usuario.');
  }
  return session;
}
