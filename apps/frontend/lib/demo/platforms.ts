/**
 * Plataformas de destino del sandbox: espejo en memoria de las rutas de conexiones, estado y sugerencias.
 */
import type { PlatformConsent } from '../../hooks/use-platform-consents';
import { demoPlatforms } from './store';

/** Espejo de gtm/platform-consent-routes.ts y platform-status-routes.ts. */
export function demoPlatformRequest(method: string, alias: string, seg: string[], body?: Record<string, unknown>): unknown {
  const list = demoPlatforms[alias] ?? [];
  const active = list.filter((consent) => consent.revokedAt === null);
  if (seg[2] === 'platform-suggestions') return { suggestions: [] };
  if (seg[2] === 'platform-status') {
    return {
      platforms: active.map((consent) => ({
        platform: consent.platform,
        state: 'installed',
        connection: { id: consent.id, alias: consent.alias },
      })),
    };
  }
  if (method === 'GET') return { consents: list };

  const text = (value: unknown) => (typeof value === 'string' && value.trim() ? value.trim() : null);
  const existing = active.find((consent) => consent.id === seg[3]);
  if (method !== 'POST' && !existing) throw new Error(`La conexión "${seg[3]}" no pertenece a "${alias}".`);
  if (method === 'DELETE') {
    existing!.revokedAt = new Date().toISOString();
    return { revoked: true };
  }
  const alias10 = text(body?.alias);
  if (alias10 && alias10.length > 10) throw new Error('El alias puede tener como máximo 10 caracteres.');
  const platform = text(body?.platform) ?? existing?.platform;
  if (!platform) throw new Error('Elige una plataforma.');
  const platformId = text(body?.platformId);
  if (active.some((consent) => consent !== existing && consent.platform === platform && consent.platformId === platformId)) {
    throw new Error('Ya existe otra conexión de esa plataforma con el mismo ID.');
  }
  if (method === 'PATCH') {
    Object.assign(existing!, { platform, platformId, alias: alias10 });
    return { updated: true };
  }
  const consent: PlatformConsent = {
    id: `demo-platform-${list.length + 1}`,
    platform,
    platformId,
    alias: alias10,
    revokedAt: null,
    galleryOwner: null,
    galleryRepository: null,
  };
  demoPlatforms[alias] = [...list, consent];
  return { consent };
}
