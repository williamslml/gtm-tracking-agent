/**
 * Detecta qué versión está publicada de verdad y la compara con la última que vio el
 * plugin. GTM no informa quién publicó, así que tampoco se supone.
 */
import type { tagmanager_v2 } from 'googleapis';
import { getGtmClient, getProperty } from '../gtm/client.js';
import { AppError } from '../lib/errors.js';
import { propertyState, updatePropertyState, type Publication } from '../store/state.js';

const MAX_PUBLICATIONS = 50;

export interface PublishedState {
  /** null: el contenedor nunca se publicó. */
  live: tagmanager_v2.Schema$ContainerVersion | null;
  current: Publication | null;
  previous: Publication | null;
  /** Se detectó ahora una publicación que el plugin no conocía. */
  changed: boolean;
  /** Versión preparada más reciente que sigue sin publicarse. */
  waiting: { containerVersionId: string; name: string } | null;
}

export async function readLiveVersion(propertyAlias: string): Promise<tagmanager_v2.Schema$ContainerVersion | null> {
  try {
    const live = await getGtmClient().getLiveVersion(await getProperty(propertyAlias));
    // Un contenedor sin publicar informa una versión vacía «0».
    return live?.containerVersionId && live.containerVersionId !== '0' ? live : null;
  } catch (error) {
    if (error instanceof AppError && error.code === 'GTM_NOT_FOUND') return null;
    throw error;
  }
}

/** Idempotente: repetirla sin cambios en GTM no registra nada. */
export async function syncPublished(propertyAlias: string): Promise<PublishedState> {
  const live = await readLiveVersion(propertyAlias);
  let changed = false;
  if (live) {
    const id = live.containerVersionId!;
    updatePropertyState(propertyAlias, (state) => {
      const last = state.publications.at(-1);
      if (last?.containerVersionId === id) return;
      changed = true;
      state.publications.push({
        containerVersionId: id,
        versionName: live.name ?? null,
        detectedAt: new Date().toISOString(),
        source: state.preparedVersions.some((version) => version.containerVersionId === id) ? 'prepared' : 'external',
        // Las versiones se numeran en orden: volver a un número menor es una reversión.
        isRollback: last !== undefined && Number(id) < Number(last.containerVersionId),
      });
      state.publications = state.publications.slice(-MAX_PUBLICATIONS);
    });
  }
  const state = propertyState(propertyAlias);
  const current = live ? (state.publications.at(-1) ?? null) : null;
  const newest = state.preparedVersions.at(-1);
  return {
    live,
    current,
    previous: state.publications.at(-2) ?? null,
    changed,
    waiting:
      newest && !state.publications.some((item) => item.containerVersionId === newest.containerVersionId)
        ? { containerVersionId: newest.containerVersionId, name: newest.name }
        : null,
  };
}

/** Las publicadas que se conocen y la activa: nunca se borran. */
export async function protectedVersionIds(propertyAlias: string): Promise<Set<string>> {
  const live = await readLiveVersion(propertyAlias);
  const state = propertyState(propertyAlias);
  return new Set([
    ...(live ? [live.containerVersionId!] : []),
    ...state.publications.map((item) => item.containerVersionId),
    ...state.preparedVersions.map((item) => item.containerVersionId),
  ]);
}
