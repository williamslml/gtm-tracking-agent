/**
 * Identidad de la app de escritorio (`GTM_AGENT_DESKTOP_AUTH=enabled`): el backend
 * local acepta el token que firma el proceso principal de Electron
 * (lib/desktop-token.ts) y lo mapea por correo al usuario local,
 * para que lib/authorize.ts siga funcionando igual. En este modo las cookies de
 * Better Auth no valen. Sin la variable, nada de este módulo se usa.
 */
import { randomUUID } from 'node:crypto';
import { asc, eq, sql } from 'drizzle-orm';
import type { FastifyRequest } from 'fastify';
import { db } from '../db/client.js';
import { member, organization, user } from '../db/schema.js';
import { seedDefaultKnowledgeForOrganization } from '../gtm/knowledge-seed.js';
import { upsertNotificationPreferences } from '../notifications/preferences.js';
import { rememberDesktopUser } from '../stape/desktop-user.js';
import { AppError } from './errors.js';
import { verifyDesktopToken, type DesktopIdentity } from './desktop-token.js';
import type { AuthenticatedSession } from './session-auth.js';

export const ORGANIZATION_HEADER = 'x-gtm-agent-organization';
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

export function isDesktopAuthEnabled(): boolean {
  return process.env.GTM_AGENT_DESKTOP_AUTH === 'enabled';
}

function originOf(value: string | undefined): string | null {
  try {
    return value ? new URL(value).origin : null;
  } catch {
    return null;
  }
}

/**
 * Motivo de rechazo de un request que no viene de este equipo, o null. Sin
 * `Origin` (llamada de servidor a servidor) se acepta: igual exige token. El
 * chequeo de `Host` corta el DNS rebinding.
 */
export function foreignRequestReason(request: FastifyRequest): 'FORBIDDEN_HOST' | 'FORBIDDEN_ORIGIN' | null {
  let hostname: string;
  try {
    hostname = new URL(`http://${request.headers.host}`).hostname;
  } catch {
    return 'FORBIDDEN_HOST';
  }
  if (!LOOPBACK_HOSTS.has(hostname)) return 'FORBIDDEN_HOST';

  const { origin } = request.headers;
  if (origin === undefined) return null;
  const allowed = originOf(process.env.APP_BASE_URL);
  return allowed !== null && origin === allowed ? null : 'FORBIDDEN_ORIGIN';
}

const pendingByEmail = new Map<string, Promise<string>>();

/** Busca el usuario local por correo; crea usuario y organización personal si faltan. */
async function provisionLocalUser(identity: DesktopIdentity): Promise<string> {
  const { email } = identity;
  const name = identity.name ?? email.split('@')[0]!;
  const [existing] = await db.select().from(user).where(sql`lower(${user.email}) = ${email}`);
  let userId = existing?.id;
  if (!userId) {
    userId = randomUUID();
    await db.insert(user).values({ id: userId, name, email, emailVerified: true });
    await upsertNotificationPreferences({ userId, email });
  } else if (!existing!.emailVerified) {
    // La cuenta de escritorio entra con la clave de su espacio; marcarla evita
    // que la limpieza de cuentas sin verificar la borre.
    await db.update(user).set({ emailVerified: true }).where(eq(user.id, userId));
  }

  const [membership] = await db.select({ id: member.id }).from(member).where(eq(member.userId, userId)).limit(1);
  if (!membership) {
    const organizationId = randomUUID();
    const createdAt = new Date();
    const ownerId = userId;
    db.transaction((tx) => {
      tx.insert(organization)
        .values({ id: organizationId, name: 'Mi organización', slug: `personal-${organizationId}`, createdAt })
        .run();
      tx.insert(member).values({ id: randomUUID(), organizationId, userId: ownerId, role: 'owner', createdAt }).run();
    });
    await seedDefaultKnowledgeForOrganization(organizationId);
  }
  return userId;
}

/** Una sola alta en curso por correo: la interfaz dispara varios requests a la vez. */
function ensureLocalUser(identity: DesktopIdentity): Promise<string> {
  const pending = pendingByEmail.get(identity.email);
  if (pending) return pending;
  const created = provisionLocalUser(identity).finally(() => pendingByEmail.delete(identity.email));
  pendingByEmail.set(identity.email, created);
  return created;
}

export async function listUserOrganizations(userId: string) {
  return db
    .select({ id: organization.id, name: organization.name, slug: organization.slug, role: member.role })
    .from(member)
    .innerJoin(organization, eq(member.organizationId, organization.id))
    .where(eq(member.userId, userId))
    .orderBy(asc(member.createdAt), asc(member.id));
}

async function resolve(request: FastifyRequest): Promise<AuthenticatedSession> {
  const token = /^Bearer ([^\s]+)$/i.exec(request.headers.authorization ?? '')?.[1];
  if (!token) throw new AppError('UNAUTHORIZED', 'Tu sesión terminó. Inicia sesión para continuar.');
  const identity = await verifyDesktopToken(token);
  const userId = await ensureLocalUser(identity);
  rememberDesktopUser(userId);

  const organizations = await listUserOrganizations(userId);
  const requested = request.headers[ORGANIZATION_HEADER];
  // El cliente solo ELIGE entre sus organizaciones; la membresía se verifica acá.
  if (requested !== undefined && !organizations.some((item) => item.id === requested)) {
    throw new AppError('UNAUTHORIZED', 'No eres integrante de esta organización.');
  }
  return {
    userId,
    email: identity.email,
    activeOrganizationId: typeof requested === 'string' ? requested : (organizations[0]?.id ?? null),
  };
}

// El gate global y authorize() piden la sesión del mismo request.
const sessionByRequest = new WeakMap<FastifyRequest, Promise<AuthenticatedSession>>();

export function requireDesktopSession(request: FastifyRequest): Promise<AuthenticatedSession> {
  let session = sessionByRequest.get(request);
  if (!session) {
    session = resolve(request);
    sessionByRequest.set(request, session);
  }
  return session;
}
