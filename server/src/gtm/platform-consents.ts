/**
 * Plataformas de destino que la persona aceptó en cada propiedad. Es lo que habilita
 * instalar la plantilla de la galería (código de terceros en su contenedor), así que
 * solo lo registra una confirmación suya, nunca un parámetro (docs/SECURITY.md).
 */
import { randomUUID } from 'node:crypto';
import { AppError } from '../lib/errors.js';
import { childLogger } from '../lib/logger.js';
import { readState, updateState, type StoredConsent } from '../store/state.js';
import {
  buildScope,
  describeScopeText,
  listContainerRoles,
  scopesIntersect,
  type ContainerScope,
  type ScopeType,
} from './container-roles.js';

const log = childLogger('gtm.platform-consents');

export type PlatformConsent = StoredConsent;

export type PlatformScopeInput = { type: ScopeType; host?: string | null; routes?: string[] } | null;

const toScope = (scope: PlatformScopeInput): ContainerScope | null => (scope ? buildScope({ scope }, null) : null);

/** Registra la conexión que la persona aceptó. Repetirla con el mismo ID la renueva. */
export async function grantPlatformConsent(input: {
  propertyAlias: string;
  platform: string;
  platformId?: string | null;
  alias?: string | null;
  galleryOwner?: string | null;
  galleryRepository?: string | null;
  scope?: PlatformScopeInput;
  consentedBy: string;
}): Promise<PlatformConsent> {
  const platformId = input.platformId ?? null;
  const scope = input.scope === undefined ? undefined : toScope(input.scope);
  const saved = updateState((state) => {
    const existing = state.consents.find(
      (item) =>
        item.propertyAlias === input.propertyAlias && item.platform === input.platform && item.platformId === platformId
    );
    const renewed = {
      galleryOwner: input.galleryOwner ?? null,
      galleryRepository: input.galleryRepository ?? null,
      consentedBy: input.consentedBy,
      consentedAt: new Date().toISOString(),
      revokedAt: null,
    };
    if (existing) {
      // Lo que no llega se conserva, salvo el alcance de una desconectada: su diálogo no lo muestra.
      const ownScope = scope !== undefined ? scope : existing.revokedAt ? null : existing.scope;
      return Object.assign(existing, renewed, { alias: input.alias ?? existing.alias, scope: ownScope });
    }
    const created: StoredConsent = {
      id: randomUUID(),
      propertyAlias: input.propertyAlias,
      platform: input.platform,
      platformId,
      alias: input.alias ?? null,
      galleryTemplateId: null,
      scope: scope ?? null,
      ...renewed,
    };
    state.consents.push(created);
    return created;
  });
  log.info({ propertyAlias: input.propertyAlias, platform: input.platform }, 'conexión de plataforma registrada');
  return saved;
}

export async function recordGalleryTemplateId(
  propertyAlias: string,
  platform: string,
  galleryTemplateId: string
): Promise<void> {
  updateState((state) => {
    for (const item of state.consents) {
      if (item.propertyAlias === propertyAlias && item.platform === platform && !item.revokedAt)
        item.galleryTemplateId = galleryTemplateId;
    }
  });
}

export async function revokePlatformConsent(consentId: string): Promise<void> {
  updateState((state) => {
    const item = state.consents.find((candidate) => candidate.id === consentId);
    if (!item) throw new AppError('VALIDATION_ERROR', `La conexión "${consentId}" no existe.`);
    item.revokedAt ??= new Date().toISOString();
  });
}

export async function updatePlatformConsent(
  consentId: string,
  input: { platformId?: string | null; alias?: string | null; scope?: PlatformScopeInput }
): Promise<void> {
  const scope = input.scope === undefined ? undefined : toScope(input.scope);
  updateState((state) => {
    const item = state.consents.find((candidate) => candidate.id === consentId);
    if (!item) throw new AppError('VALIDATION_ERROR', `La conexión "${consentId}" no existe.`);
    if (input.platformId !== undefined) {
      const platformId = input.platformId;
      const collision = state.consents.find(
        (other) =>
          other.id !== consentId &&
          other.propertyAlias === item.propertyAlias &&
          other.platform === item.platform &&
          other.platformId === platformId
      );
      if (collision) {
        throw new AppError(
          'VALIDATION_ERROR',
          collision.revokedAt === null
            ? 'Ya existe otra conexión de esa plataforma con el mismo ID.'
            : 'Ya hubo una conexión de esa plataforma con el mismo ID. Agrégala de nuevo en lugar de editar esta.'
        );
      }
      item.platformId = platformId;
    }
    if (input.alias !== undefined) item.alias = input.alias;
    if (scope !== undefined) item.scope = scope;
  });
}

export async function getPlatformConsents(propertyAlias: string): Promise<PlatformConsent[]> {
  return readState().consents.filter((item) => item.propertyAlias === propertyAlias);
}

export async function getPlatformConsentById(consentId: string): Promise<PlatformConsent | null> {
  return readState().consents.find((item) => item.id === consentId) ?? null;
}

const isActive = (item: StoredConsent, propertyAlias: string, platform: string) =>
  item.propertyAlias === propertyAlias && item.platform === platform && item.revokedAt === null;

export async function getActivePlatformConsent(
  propertyAlias: string,
  platform: string,
  platformId?: string | null
): Promise<PlatformConsent | null> {
  return (
    readState().consents.find(
      (item) => isActive(item, propertyAlias, platform) && (!platformId || item.platformId === platformId)
    ) ?? null
  );
}

async function listActivePlatformIds(propertyAlias: string, platform: string): Promise<string[]> {
  return readState().consents.flatMap((item) =>
    isActive(item, propertyAlias, platform) && item.platformId ? [item.platformId] : []
  );
}

/** Sin una conexión aceptada por la persona no se instala ninguna plantilla ni se crea el tag. */
export async function assertPlatformConsent(
  propertyAlias: string,
  platform: string,
  platformId?: string | null
): Promise<PlatformConsent> {
  const consent = await getActivePlatformConsent(propertyAlias, platform, platformId);
  if (consent) return consent;
  const registered = platformId ? await listActivePlatformIds(propertyAlias, platform) : [];
  const detail = registered.length > 0 ? ` Los IDs conectados son: ${registered.join(', ')}.` : '';
  throw new AppError(
    'VALIDATION_ERROR',
    `La plataforma "${platform}" no está conectada en "${propertyAlias}"${platformId ? ` con el ID "${platformId}"` : ''}.${detail} Conéctala con gtm_connect_platform; la persona tiene que aceptarla.`
  );
}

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

/** Conexiones vigentes de las propiedades registradas, con su alcance efectivo. */
export async function listPlatformConnections(client?: string): Promise<ScopedPlatformConnection[]> {
  const scopes = new Map((await listContainerRoles(client)).map((record) => [record.propertyAlias, record.scope]));
  return readState().consents.flatMap((item) => {
    const containerScope = scopes.get(item.propertyAlias);
    if (!containerScope || item.revokedAt) return [];
    return [
      {
        id: item.id,
        propertyAlias: item.propertyAlias,
        platform: item.platform,
        platformId: item.platformId,
        alias: item.alias,
        scope: item.scope ?? containerScope,
        inheritsContainerScope: item.scope === null,
      },
    ];
  });
}

/**
 * Aviso suave, nunca un bloqueo. Mandar el mismo evento a varios destinos
 * distintos (dos GA4, GA4 y Meta, dos píxeles) es normal y no se avisa. Solo
 * cuenta doble el MISMO ID de destino (mismo G-XXXX, mismo píxel, mismo
 * proyecto de Clarity) conectado desde más de un contenedor con alcances que
 * comparten alguna ruta: ahí el mismo evento le llega dos veces.
 */
export const findDuplicateDestinations = (connections: ScopedPlatformConnection[]): string[] =>
  duplicateDestinations(connections).map((item) => item.message);

/** Lo mismo con las propiedades que comparten el destino, para no buscarlas dentro del texto. */
export function duplicateDestinations(
  connections: ScopedPlatformConnection[]
): Array<{ propertyAliases: [string, string]; message: string }> {
  const found: ReturnType<typeof duplicateDestinations> = [];
  for (let i = 0; i < connections.length; i++) {
    for (let j = i + 1; j < connections.length; j++) {
      const [a, b] = [connections[i]!, connections[j]!];
      if (a.platform !== b.platform || !a.platformId || a.platformId !== b.platformId) continue;
      if (a.propertyAlias === b.propertyAlias || !scopesIntersect(a.scope, b.scope)) continue;
      found.push({
        propertyAliases: [a.propertyAlias, b.propertyAlias],
        message: `${a.platformId} recibe eventos desde ${a.propertyAlias} y desde ${b.propertyAlias} en ${describeScopeText(a.scope)}. Si los dos envían el mismo evento, se cuenta dos veces.`,
      });
    }
  }
  return found;
}
