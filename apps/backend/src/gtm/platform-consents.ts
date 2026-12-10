/**
 * Conexiones ("Partners") de una propiedad: qué plataformas puede usar el
 * agente y con qué datos (ver `platform_consents` en db/schema.ts y
 * SECURITY.md §24).
 *
 * Es el gate de seguridad del flujo de destinos: instalar una plantilla
 * oficial de la galería mete código de terceros en el contenedor del cliente
 * (`templates.import_from_gallery` exige `acknowledgePermissions: true`), así
 * que sólo se permite con una conexión **registrada** por una acción humana
 * autenticada — nunca con un parámetro que el modelo de IA pueda fabricar
 * (mismo principio que `approval_records` para publicar).
 *
 * Propuesta "Partners" (2026-09-17): cada conexión tiene **alias** y pueden
 * existir **varias por plataforma** (ej. 3 GA4 distintos: "GA4 - Tienda
 * Principal", "GA4 - Blog"). El usuario las configura una vez y después el
 * chat sólo las selecciona por alias, sin volver a cargar IDs.
 */
import { randomUUID } from 'node:crypto';
import { and, eq, isNull } from 'drizzle-orm';
import { db } from '../db/client.js';
import { gtmProperties, platformConsents } from '../db/schema.js';
import {
  buildScope,
  describeScopeText,
  getContainerRole,
  isUrlInScope,
  scopesIntersect,
  type ContainerScope,
  type ScopeType,
} from './container-roles.js';
import { AppError } from '../lib/errors.js';
import { childLogger } from '../lib/logger.js';

const log = childLogger('gtm.platform-consents');

export interface PlatformConsent {
  id: string;
  propertyAlias: string;
  platform: string;
  platformId: string | null;
  alias: string | null;
  galleryOwner: string | null;
  galleryRepository: string | null;
  /** Id de la plantilla en la galería: define el type del tag (`cvt_<id>`). */
  galleryTemplateId: string | null;
  consentedByUserId: string;
  consentedAt: Date;
  revokedAt: Date | null;
  /** `null`: todo el alcance del contenedor que la envía. */
  scope: ContainerScope | null;
}

export type PlatformScopeInput = { type: ScopeType; host?: string | null; routes?: string[] } | null;

type ConsentRow = typeof platformConsents.$inferSelect;

function toConsent(row: ConsentRow): PlatformConsent {
  return {
    id: row.id,
    propertyAlias: row.propertyAlias,
    platform: row.platform,
    platformId: row.platformId ?? null,
    alias: row.alias ?? null,
    galleryOwner: row.galleryOwner ?? null,
    galleryRepository: row.galleryRepository ?? null,
    galleryTemplateId: row.galleryTemplateId ?? null,
    consentedByUserId: row.consentedByUserId,
    consentedAt: row.consentedAt,
    revokedAt: row.revokedAt ?? null,
    scope: row.scopeType
      ? { type: row.scopeType, host: row.scopeHost ?? null, routes: row.scopeType === 'routes' ? (row.scopeRoutes ?? []) : [] }
      : null,
  };
}

/** Columnas de alcance a guardar; `null` borra el alcance propio (vale el del contenedor). */
function scopeColumns(scope: PlatformScopeInput) {
  if (!scope) return { scopeType: null, scopeHost: null, scopeRoutes: [] as string[] };
  const built = buildScope({ scope }, null);
  return { scopeType: built.type, scopeHost: built.host, scopeRoutes: built.routes };
}

/**
 * Registra (o reactiva) una conexión. La identidad es
 * (propiedad, plataforma, ID de la plataforma): volver a guardar la misma
 * conexión la actualiza (alias, credenciales de galería) en vez de duplicarla.
 */
export async function grantPlatformConsent(input: {
  propertyAlias: string;
  platform: string;
  platformId?: string | null;
  alias?: string | null;
  galleryOwner?: string | null;
  galleryRepository?: string | null;
  scope?: PlatformScopeInput;
  userId: string;
}): Promise<PlatformConsent> {
  const now = new Date();
  const platformId = input.platformId ?? null;
  const scope = input.scope !== undefined ? scopeColumns(input.scope) : {};
  const values = {
    id: randomUUID(),
    propertyAlias: input.propertyAlias,
    platform: input.platform,
    platformId,
    alias: input.alias ?? null,
    galleryOwner: input.galleryOwner ?? null,
    galleryRepository: input.galleryRepository ?? null,
    consentedByUserId: input.userId,
    consentedAt: now,
    revokedAt: null,
    ...scope,
  };
  // El índice único no frena duplicados sin ID (SQLite trata cada NULL como
  // distinto): ese caso se actualiza a mano en vez de insertar otra fila.
  const withoutId =
    platformId === null
      ? (await getPlatformConsents(input.propertyAlias)).find(
          (consent) => consent.platform === input.platform && consent.platformId === null
        )
      : undefined;
  const renewed = {
    alias: values.alias,
    galleryOwner: values.galleryOwner,
    galleryRepository: values.galleryRepository,
    consentedByUserId: values.consentedByUserId,
    consentedAt: values.consentedAt,
    revokedAt: null,
    ...scope,
  };
  if (withoutId) {
    await db.update(platformConsents).set(renewed).where(eq(platformConsents.id, withoutId.id));
  } else {
    await db
      .insert(platformConsents)
      .values(values)
      .onConflictDoUpdate({
        target: [platformConsents.propertyAlias, platformConsents.platform, platformConsents.platformId],
        set: renewed,
      });
  }
  log.info(
    { propertyAlias: input.propertyAlias, platform: input.platform, platformId, userId: input.userId },
    'conexión de plataforma registrada'
  );
  const saved = await getPlatformConsents(input.propertyAlias);
  const match = saved.find(
    (consent) => consent.platform === input.platform && (consent.platformId ?? null) === platformId
  );
  return match ?? toConsent({ ...values, galleryTemplateId: null, scopeType: null, scopeHost: null, scopeRoutes: [], ...scope } as ConsentRow);
}

/**
 * Guarda el id de la plantilla EN LA GALERÍA que GTM nos devolvió al instalar
 * (o detectar) la plantilla de esa plataforma.
 *
 * Con esto la detección no depende solo de `owner`/`repository`, que cambian si
 * el autor mueve el repositorio: `galleryTemplateId` es el dato que GTM
 * mantiene a través de los redirects (doc de `GalleryReference`). Se escribe
 * best-effort: si la conexión ya no existe, no es un error que rompa el flujo
 * de crear el tag.
 */
export async function recordGalleryTemplateId(
  propertyAlias: string,
  platform: string,
  galleryTemplateId: string
): Promise<void> {
  const consents = await getPlatformConsents(propertyAlias).catch(() => []);
  const active = consents.filter(
    (consent) => consent.platform === platform && consent.revokedAt === null && consent.galleryTemplateId !== galleryTemplateId
  );
  for (const consent of active) {
    await db.update(platformConsents).set({ galleryTemplateId }).where(eq(platformConsents.id, consent.id));
  }
  if (active.length > 0) {
    log.info({ propertyAlias, platform, galleryTemplateId }, 'galleryTemplateId registrado en la conexión');
  }
}

/** Revoca una conexión puntual (la fila queda por auditoría, con `revokedAt`). */
export async function revokePlatformConsent(consentId: string): Promise<void> {
  await db.update(platformConsents).set({ revokedAt: new Date() }).where(eq(platformConsents.id, consentId));
  log.info({ consentId }, 'conexión de plataforma revocada');
}

/**
 * Actualiza una conexión desde el popup de edición: alias, ID y/o plataforma
 * (pedido explícito del usuario, 2026-09-17). Sin argumento no hace nada.
 *
 * La identidad real de una conexión es (propiedad, plataforma, ID de la
 * plataforma), y sobre esas tres columnas hay un índice único — así que si el
 * cambio la deja idéntica a **otra** conexión viva de la misma propiedad, se
 * avisa con un error legible en vez de dejar que reviente la constraint.
 */
export async function updatePlatformConsent(
  consentId: string,
  input: { platform?: string; platformId?: string | null; alias?: string | null; scope?: PlatformScopeInput }
): Promise<void> {
  const patch: {
    platform?: string;
    platformId?: string | null;
    alias?: string | null;
    scopeType?: ScopeType | null;
    scopeHost?: string | null;
    scopeRoutes?: string[];
  } = {};
  if (input.platform !== undefined) patch.platform = input.platform;
  if (input.platformId !== undefined) patch.platformId = input.platformId;
  if (input.alias !== undefined) patch.alias = input.alias;
  if (input.scope !== undefined) Object.assign(patch, scopeColumns(input.scope));
  if (Object.keys(patch).length === 0) return;

  const existing = await getPlatformConsentById(consentId);
  if (!existing) {
    throw new AppError('VALIDATION_ERROR', `La conexión "${consentId}" no existe.`);
  }

  if (patch.platform !== undefined || patch.platformId !== undefined) {
    const nextPlatform = patch.platform ?? existing.platform;
    const nextPlatformId = patch.platformId !== undefined ? patch.platformId : existing.platformId;
    const siblings = await getPlatformConsents(existing.propertyAlias);
    const collision = siblings.find(
      (consent) =>
        consent.id !== consentId &&
        consent.platform === nextPlatform &&
        (consent.platformId ?? null) === (nextPlatformId ?? null)
    );
    // Una conexión quitada sigue ocupando el índice único: sin este aviso, la
    // base rechazaba el cambio con un error interno.
    if (collision) {
      throw new AppError(
        'VALIDATION_ERROR',
        collision.revokedAt === null
          ? 'Ya existe otra conexión de esa plataforma con el mismo ID.'
          : 'Ya hubo una conexión de esa plataforma con el mismo ID. Agrégala de nuevo en lugar de editar esta.'
      );
    }
  }

  await db.update(platformConsents).set(patch).where(eq(platformConsents.id, consentId));
  log.info({ consentId, ...patch }, 'conexión de plataforma actualizada');
}

/** Todas las conexiones de una propiedad, con su estado. */
export async function getPlatformConsents(propertyAlias: string): Promise<PlatformConsent[]> {
  const rows = await db.select().from(platformConsents).where(eq(platformConsents.propertyAlias, propertyAlias));
  return rows.map(toConsent);
}

/** Una conexión puntual por id (para el PATCH/DELETE de la UI). */
export async function getPlatformConsentById(consentId: string): Promise<PlatformConsent | null> {
  const rows = await db.select().from(platformConsents).where(eq(platformConsents.id, consentId));
  return rows[0] ? toConsent(rows[0]) : null;
}

/**
 * La conexión vigente (no revocada) de una plataforma, o `null`. Con varias
 * conexiones de la misma plataforma devuelve la primera: para el gate alcanza
 * con que exista UNA (el agente instala la plantilla una sola vez).
 */
export async function getActivePlatformConsent(
  propertyAlias: string,
  platform: string,
  platformId?: string | null
): Promise<PlatformConsent | null> {
  // Un contenedor puede tener VARIAS conexiones de la misma plataforma, cada una
  // con su ID (ej. dos píxeles de Meta, o GA4 - Tienda y GA4 - Blog). Cuando el
  // llamador conoce el ID (el tag que se está creando), se busca ESE; si no, se
  // devuelve la primera activa.
  const filtros = [
    eq(platformConsents.propertyAlias, propertyAlias),
    eq(platformConsents.platform, platform),
    isNull(platformConsents.revokedAt),
  ];
  if (platformId) filtros.push(eq(platformConsents.platformId, platformId));
  const rows = await db.select().from(platformConsents).where(and(...filtros));
  return rows[0] ? toConsent(rows[0]) : null;
}

/** IDs registrados (activos) para una plataforma: sirve para el mensaje de error. */
export async function listActivePlatformIds(propertyAlias: string, platform: string): Promise<string[]> {
  const rows = await db
    .select()
    .from(platformConsents)
    .where(
      and(
        eq(platformConsents.propertyAlias, propertyAlias),
        eq(platformConsents.platform, platform),
        isNull(platformConsents.revokedAt)
      )
    );
  return rows.map((row) => row.platformId).filter((id): id is string => Boolean(id));
}

/**
 * Falla cerrado si no hay ninguna conexión vigente de esa plataforma. Lo llaman
 * las tools que instalan plantillas o crean bases — el modelo nunca puede
 * saltearlo con un parámetro.
 */
export async function assertPlatformConsent(
  propertyAlias: string,
  platform: string,
  platformId?: string | null
): Promise<PlatformConsent> {
  const consent = await getActivePlatformConsent(propertyAlias, platform, platformId);
  if (!consent) {
    // Con varias conexiones de la misma plataforma, el ID importa: si el tag usa
    // un ID que no está registrado, se dice cuáles SÍ están (en vez de aceptar
    // cualquier conexión de la plataforma).
    const registrados = platformId ? await listActivePlatformIds(propertyAlias, platform) : [];
    const detalle =
      registrados.length > 0
        ? ` Los IDs registrados para "${platform}" en "${propertyAlias}" son: ${registrados.join(', ')}.`
        : '';
    throw new AppError(
      'VALIDATION_ERROR',
      `La plataforma "${platform}" no tiene una integración registrada para "${propertyAlias}"${
        platformId ? ` con el ID "${platformId}"` : ''
      }.${detalle} Se registra cuando el usuario agrega la plataforma en el panel de Plataformas (detalle de la propiedad).`
    );
  }
  return consent;
}

/** Conexión vigente con el alcance que realmente aplica (el propio o el del contenedor). */
export interface ScopedPlatformConnection {
  id: string;
  propertyAlias: string;
  platform: string;
  platformId: string | null;
  alias: string | null;
  scope: ContainerScope;
  /** `true` si el alcance es el del contenedor (la conexión no tiene uno propio). */
  inheritsContainerScope: boolean;
}

/** Conexiones vigentes de las propiedades conectadas de la organización, con su alcance efectivo. */
export async function listOrganizationPlatformConnections(organizationId: string): Promise<ScopedPlatformConnection[]> {
  const rows = await db
    .select({ consent: platformConsents })
    .from(platformConsents)
    .innerJoin(gtmProperties, eq(gtmProperties.alias, platformConsents.propertyAlias))
    .where(and(eq(gtmProperties.organizationId, organizationId), isNull(gtmProperties.disconnectedAt), isNull(platformConsents.revokedAt)));
  const containerScopes = new Map<string, ContainerScope>();
  const result: ScopedPlatformConnection[] = [];
  for (const { consent: row } of rows) {
    const consent = toConsent(row);
    if (!containerScopes.has(consent.propertyAlias)) {
      containerScopes.set(consent.propertyAlias, (await getContainerRole(consent.propertyAlias)).scope);
    }
    result.push({
      id: consent.id,
      propertyAlias: consent.propertyAlias,
      platform: consent.platform,
      platformId: consent.platformId,
      alias: consent.alias,
      scope: consent.scope ?? containerScopes.get(consent.propertyAlias)!,
      inheritsContainerScope: consent.scope === null,
    });
  }
  return result;
}

/**
 * Aviso suave, nunca un bloqueo. Mandar el mismo evento a varios destinos
 * distintos (dos GA4, GA4 y Meta, dos píxeles) es normal y no se avisa. Solo
 * cuenta doble el MISMO ID de destino (mismo G-XXXX, mismo píxel, mismo
 * proyecto de Clarity) conectado desde más de un contenedor con alcances que
 * comparten alguna ruta: ahí el mismo evento le llega dos veces.
 */
export function findDuplicateDestinations(connections: ScopedPlatformConnection[]): string[] {
  const warnings: string[] = [];
  for (let i = 0; i < connections.length; i++) {
    for (let j = i + 1; j < connections.length; j++) {
      const [a, b] = [connections[i]!, connections[j]!];
      if (a.platform !== b.platform || !a.platformId || a.platformId !== b.platformId) continue;
      if (a.propertyAlias === b.propertyAlias || !scopesIntersect(a.scope, b.scope)) continue;
      warnings.push(
        `${a.platformId} recibe eventos desde ${a.propertyAlias} y desde ${b.propertyAlias} en ${describeScopeText(a.scope)}. Si los dos envían el mismo evento, se cuenta dos veces.`
      );
    }
  }
  return warnings;
}

/** Destinos de una plataforma para una URL: todas las conexiones cuyo alcance la cubre. */
export function selectConnectionsForUrl(
  connections: ScopedPlatformConnection[],
  platform: string,
  url: string
): ScopedPlatformConnection[] {
  return connections.filter((connection) => connection.platform === platform && isUrlInScope(connection.scope, url));
}

