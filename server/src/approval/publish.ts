/**
 * Publica una versión que ya existe: la preparada, o una anterior para volver atrás. Es el único
 * camino que cambia el sitio, y solo avanza si la persona lo confirma en un diálogo.
 */
import { readLiveVersion, syncPublished } from '../catalog/published.js';
import { getGtmClient, getProperty } from '../gtm/client.js';
import { listProperties } from '../gtm/property-registry.js';
import { QA_VERSION_PREFIX } from '../gtm/versions.js';
import { AppError } from '../lib/errors.js';
import type { tagmanager_v2 } from 'googleapis';
import type { Operation } from '../lib/operation.js';
import { withPropertyLock } from '../lib/process-lock.js';
import type { Question } from '../mcp/ask.js';
import { callStape } from '../stape/gateway.js';
import { propertyState, updatePropertyState } from '../store/state.js';
import { ALL_KINDS, listChanges, type EntityChange } from './changes.js';
import { assertVersionIsPublishable, managedKeys } from './release.js';


export type PublishKind = 'prepared' | 'published-before' | 'unknown';

export interface PublishedVersion {
  published: { containerVersionId: string; name: string | null };
  previous: { containerVersionId: string; name: string | null } | null;
  kind: PublishKind;
  /** Vuelve a una versión con un número menor que la que estaba publicada. */
  isRollback: boolean;
  warnings: string[];
}

type Version = tagmanager_v2.Schema$ContainerVersion;

/**
 * Líneas del diálogo: solo cantidades y solo las que tienen algo, para que mida lo mismo con 2 cambios
 * que con 200. El detalle va en la conversación.
 */
function summarize(live: Version | null, version: Version, changes: EntityChange[], kind: PublishKind): string[] {
  const before = new Map((live?.tag ?? []).map((tag) => [tag.tagId, tag]));
  const after = version.tag ?? [];
  const afterIds = new Set(after.map((tag) => tag.tagId));
  const changed = new Set(changes.filter((item) => item.type === 'tag' && item.change === 'changed').map((item) => item.id));
  // Un tag que queda en pausa no funciona en el sitio, sea nuevo o ya publicado.
  const paused = after.filter((tag) => tag.paused === true && before.get(tag.tagId)?.paused !== true);
  const pausedIds = new Set(paused.map((tag) => tag.tagId));
  const counts: Array<[string, number]> = [
    ['Tags nuevos', after.filter((tag) => !before.has(tag.tagId) && !pausedIds.has(tag.tagId)).length],
    ['Tags modificados', after.filter((tag) => changed.has(tag.tagId ?? '') && !pausedIds.has(tag.tagId)).length],
    ['Tags eliminados', [...before.keys()].filter((id) => !afterIds.has(id)).length],
    ['Tags pausados', paused.length],
  ];
  const qa = kind === 'published-before' ? 'Ya publicada' : kind === 'unknown' ? 'Sin probar' : paused.length > 0 ? 'Con pendientes' : 'Aprobado';
  return [...counts.filter(([, total]) => total > 0).map(([label, total]) => `${label}: ${total}`), `QA: ${qa}`];
}

const siteOf = (baseUrl: string | null | undefined, fallback: string) => {
  try {
    return baseUrl ? new URL(baseUrl).host : fallback;
  } catch {
    return fallback;
  }
};

export async function publishVersion(
  propertyAlias: string,
  containerVersionId: string,
  { ask, operation = {} }: { ask: (question: Question) => Promise<unknown>; operation?: Operation }
): Promise<PublishedVersion> {
  return withPropertyLock(
    propertyAlias,
    async () => {
      const property = await getProperty(propertyAlias);
      operation.progress?.(0, 3, 'Revisando la versión');
      const [live, version] = await Promise.all([readLiveVersion(propertyAlias), getGtmClient().getVersion(property, containerVersionId)]);
      if (live?.containerVersionId === containerVersionId) throw new AppError('VALIDATION_ERROR', `La versión ${containerVersionId} ya es la publicada.`);
      if (version.name?.startsWith(QA_VERSION_PREFIX)) {
        throw new AppError('VALIDATION_ERROR', 'Esa versión es de una prueba de QA: tiene activos cambios sin aprobar y no se publica. Prepara una con gtm_prepare_version.');
      }
      if (!version.fingerprint) throw new AppError('GTM_API_ERROR', 'GTM no devolvió la huella de la versión, así que no se publicó.');
      const state = propertyState(propertyAlias);
      const kind: PublishKind = state.publications.some((item) => item.containerVersionId === containerVersionId)
        ? 'published-before'
        : state.preparedVersions.some((item) => item.containerVersionId === containerVersionId)
          ? 'prepared'
          : 'unknown';
      // Una aprobación de QA pudo vencer desde que se preparó.
      if (kind === 'prepared') await assertVersionIsPublishable(propertyAlias, version);
      const isRollback = live !== null && Number(containerVersionId) < Number(live.containerVersionId);
      const changes = listChanges(live, version, await managedKeys(propertyAlias), ALL_KINDS);

      operation.signal?.throwIfAborted();
      const container = property.containerPublicId ?? property.containerId;
      const site = siteOf(property.baseUrl, container);
      // Con dos contenedores en el mismo sitio, el sitio solo no dice cuál se publica.
      const isShared = (await listProperties()).some((other) => other.alias !== property.alias && siteOf(other.baseUrl, '') === site);
      const where = isShared && site !== container ? `${site} (${container})` : site;
      await ask({
        message: [
          `¿${isRollback ? 'Volver a' : 'Publicar'} la versión ${containerVersionId} en ${where}?`,
          '',
          ...summarize(live, version, changes, kind),
        ].join('\n'),
        confirm: isRollback ? 'Sí, volver' : 'Sí, publicar',
      });

      operation.signal?.throwIfAborted();
      operation.progress?.(1, 3, 'Publicando');
      await callStape('publish', 'gtm', 'gtm_version_write', {
        action: 'publish',
        accountId: property.accountId,
        containerId: property.containerId,
        containerVersionId,
        fingerprint: version.fingerprint,
      });

      operation.progress?.(2, 3, 'Comprobando lo publicado');
      const { live: now, previous } = await syncPublished(propertyAlias);
      if (now?.containerVersionId !== containerVersionId) {
        throw new AppError('GTM_API_ERROR', `GTM no confirmó la publicación: sigue publicada la versión ${now?.containerVersionId ?? 'anterior'}. Revísalo en Google Tag Manager.`);
      }
      updatePropertyState(propertyAlias, (draft) => {
        const last = draft.publications.at(-1);
        if (last?.containerVersionId === containerVersionId) last.viaPlugin = true;
      });
      operation.progress?.(3, 3, 'Publicada');
      return {
        published: { containerVersionId, name: version.name ?? null },
        previous: previous && { containerVersionId: previous.containerVersionId, name: previous.versionName },
        kind,
        isRollback,
        warnings: [
          'Los sitios tardan unos minutos en recibir la versión nueva.',
          ...(isRollback ? ['El workspace no cambió: los cambios que causaron el problema siguen ahí hasta corregirlos.'] : []),
          ...(kind === 'unknown' ? ['Esta versión no pasó por el QA del plugin: pruébala en el sitio.'] : []),
        ],
      };
    },
    { signal: operation.signal }
  );
}
