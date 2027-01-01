/** Qué propiedades cargan una versión anterior del SDK del plugin y si conviene actualizarlas. */
import { readLiveVersion } from '../catalog/published.js';
import { latestSdkVersion, newsBetween, type SdkNews } from '../config/sdk-changelog.js';
import { compareVersions, sdkRelease } from '../config/sdk-release.js';
import { AppError } from '../lib/errors.js';
import { inParallel, type Operation } from '../lib/operation.js';
import { concurrencyFromEnv } from '../stape/scheduler.js';
import { propertyState, updatePropertyState } from '../store/state.js';
import { getGtmClient, getProperty, listProperties } from './client.js';
import { getSdkRoleBlockReason, TRACKING_SDK_ROLE_MESSAGES } from './tracking-sdk-hub.js';
import { isSdkVerified, readSdkInstallation } from './tracking-sdk-install.js';

export interface SdkUpdate {
  propertyAlias: string;
  /** Versión que carga hoy el sitio publicado. */
  published: string;
  available: string;
  level: SdkNews['level'];
  reasons: string[];
  /** El workspace ya tiene la versión nueva: solo falta probarla y publicarla. */
  readyInWorkspace: boolean;
  /** false: es opcional y ya se avisó de esta versión. No se insiste. */
  announce: boolean;
  /** Por qué el plugin no la puede actualizar, si es el caso. */
  blocked: string | null;
}

export interface SdkUpdates {
  available: string | null;
  /** Hay una versión más nueva que la que trae el plugin: primero se actualiza el plugin. null: no se pudo saber. */
  pluginOutdated: boolean | null;
  updates: SdkUpdate[];
  upToDate: string[];
  /** No cargan el SDK del plugin: usan uno propio o ninguno. */
  notUsed: string[];
  notChecked: Array<{ propertyAlias: string; reason: string }>;
}

async function isReadyInWorkspace(propertyAlias: string): Promise<boolean> {
  const property = await getProperty(propertyAlias);
  if (!property.activeWorkspaceId) return false;
  // El workspace es un detalle: si ya no existe o no se puede leer, el aviso sigue siendo válido.
  const tags = await getGtmClient()
    .listTags(property, property.activeWorkspaceId)
    .catch(() => []);
  return readSdkInstallation(tags).state === 'current';
}

/** Con una propiedad, un aviso opcional se da una sola vez por versión. Con todas, se listan siempre. */
export async function listSdkUpdates(propertyAlias: string | undefined, operation: Operation): Promise<SdkUpdates> {
  const { commit, version: available } = sdkRelease();
  const aliases = propertyAlias ? [propertyAlias] : (await listProperties()).map(({ alias }) => alias);
  const latest = latestSdkVersion();
  const result: SdkUpdates = {
    available: commit ? available : null,
    pluginOutdated: null,
    updates: [],
    upToDate: [],
    notUsed: [],
    notChecked: [],
  };

  let done = 0;
  await inParallel(aliases, concurrencyFromEnv(), async (alias) => {
    operation.signal?.throwIfAborted();
    operation.progress?.(done++, aliases.length, `Revisando ${alias}`);
    try {
      const tags = (await readLiveVersion(alias))?.tag ?? [];
      const { state, version } = readSdkInstallation(tags);
      const order = version ? compareVersions(version, available) : 0;
      if (state === 'duplicated') {
        result.notChecked.push({
          propertyAlias: alias,
          reason: 'Tiene más de un tag que carga el SDK. Hay que dejar uno solo.',
        });
      } else if (state === 'missing' || state === 'other-origin' || !version) {
        result.notUsed.push(alias);
      } else if (!commit || order > 0 || (order === 0 && isSdkVerified(tags))) {
        result.upToDate.push(alias);
      } else {
        const [blocked, readyInWorkspace] = await Promise.all([
          getSdkRoleBlockReason(alias),
          isReadyInWorkspace(alias),
        ]);
        const news: Pick<SdkUpdate, 'level' | 'reasons'> =
          order === 0
            ? { level: 'recommended', reasons: ['El tag carga el SDK sin comprobar que el archivo sea el original.'] }
            : newsBetween(version, available);
        const announce = !propertyAlias || news.level === 'recommended' || propertyState(alias).sdkNotice !== available;
        if (propertyAlias) updatePropertyState(alias, (property) => void (property.sdkNotice = available));
        result.updates.push({
          propertyAlias: alias,
          published: version,
          available,
          ...news,
          readyInWorkspace,
          announce,
          blocked: blocked && TRACKING_SDK_ROLE_MESSAGES[blocked],
        });
      }
    } catch (error) {
      operation.signal?.throwIfAborted();
      result.notChecked.push({
        propertyAlias: alias,
        reason: error instanceof AppError ? error.message : 'Ocurrió un error inesperado.',
      });
    }
  });
  // Las lecturas terminan en cualquier orden; la lista se entrega en el de las propiedades.
  const inOrder = (a: string, b: string) => aliases.indexOf(a) - aliases.indexOf(b);
  result.upToDate.sort(inOrder);
  result.notUsed.sort(inOrder);
  for (const list of [result.updates, result.notChecked])
    list.sort((a, b) => inOrder(a.propertyAlias, b.propertyAlias));

  const newest = await latest;
  result.pluginOutdated = newest === null ? null : compareVersions(newest, available) > 0;
  result.updates.sort((a, b) => Number(a.level === 'optional') - Number(b.level === 'optional'));
  return result;
}
