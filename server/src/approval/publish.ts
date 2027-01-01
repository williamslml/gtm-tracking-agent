/**
 * Publica versiones que ya existen: las preparadas, o una anterior para volver atrás. Es el único
 * camino que cambia el sitio, y solo avanza si la persona lo confirma en un diálogo.
 */
import type { tagmanager_v2 } from 'googleapis';
import { testedFingerprint } from '../catalog/config-fingerprint.js';
import { readLiveVersion, syncPublished } from '../catalog/published.js';
import { stripAgentPrefix } from '../gtm/attribution.js';
import { getGtmClient, getProperty, type GtmPropertyRecord } from '../gtm/client.js';
import { suggestPlatforms } from '../gtm/platform-suggestions.js';
import { listProperties } from '../gtm/property-registry.js';
import { QA_VERSION_PREFIX } from '../gtm/versions.js';
import { containerLabel, dialogText, nameList } from '../lib/dialog.js';
import { AppError } from '../lib/errors.js';
import type { Operation } from '../lib/operation.js';
import { withPropertyLocks } from '../lib/process-lock.js';
import type { Question } from '../mcp/ask.js';
import { assertConnected, type FirstWrites } from '../mcp/tool.js';
import { callStape, UnansweredError } from '../stape/gateway.js';
import { propertyState, updatePropertyState } from '../store/state.js';
import { ALL_KINDS, listChanges } from './changes.js';
import { LINKER_TYPE } from './publish-split.js';
import { assertVersionIsPublishable, managedKeys } from './release.js';

export type PublishKind = 'prepared' | 'published-before' | 'unknown';

export interface VersionRef {
  propertyAlias: string;
  containerVersionId: string;
}

export interface PublishedVersion extends VersionRef {
  name: string | null;
  previous: { containerVersionId: string; name: string | null } | null;
  kind: PublishKind;
  /** Vuelve a una versión con un número menor que la que estaba publicada. */
  isRollback: boolean;
}

export interface PublishResult {
  published: PublishedVersion[];
  /** `unconfirmed`: no se pudo saber si GTM la publicó. */
  failed: (VersionRef & { reason: string; unconfirmed: boolean }) | null;
  excluded: Array<VersionRef & { reason: string }>;
  notAttempted: VersionRef[];
  warnings: string[];
}

type Version = tagmanager_v2.Schema$ContainerVersion;
type Tag = tagmanager_v2.Schema$Tag;

interface Candidate extends VersionRef {
  property: GtmPropertyRecord;
  version: Version;
  live: Version | null;
  kind: PublishKind;
  isRollback: boolean;
  lines: string[];
}

const nameOf = (tag: Tag) => stripAgentPrefix(tag.name ?? tag.tagId ?? '');

/** Cuentas a las que envían los tags, también si el ID sale de una constante. */
function destinations(content: Version | null): Set<string> {
  const constants = new Map(
    (content?.variable ?? [])
      .filter((item) => item.type === 'c')
      .map((item) => [`{{${item.name}}}`, item.parameter?.find((entry) => entry.key === 'value')?.value ?? ''])
  );
  const resolve = (
    parameters: tagmanager_v2.Schema$Parameter[] | undefined
  ): tagmanager_v2.Schema$Parameter[] | undefined =>
    parameters?.map((item) => ({
      ...item,
      value: item.value ? (constants.get(item.value) ?? item.value) : item.value,
      list: resolve(item.list),
      map: resolve(item.map),
    }));
  // Solo las variables que algún tag lee, también a través de otra: una sin usar no envía nada.
  const used = new Set<tagmanager_v2.Schema$Variable>();
  const queue: unknown[] = [...(content?.tag ?? [])];
  while (queue.length > 0) {
    const text = JSON.stringify(queue.pop());
    for (const item of content?.variable ?? []) {
      if (used.has(item) || !text.includes(`{{${item.name}}}`)) continue;
      used.add(item);
      queue.push(item);
    }
  }
  const all = [...(content?.tag ?? []), ...([...used] as Tag[])].map((tag) => ({
    ...tag,
    parameter: resolve(tag.parameter),
  }));
  return new Set(suggestPlatforms(all, content?.customTemplate ?? []).map((item) => item.platformId));
}

/** Lo que el diálogo dice de una versión. Solo salen las líneas que tienen algo. */
function describe(live: Version | null, version: Version, managed: ReadonlySet<string>, kind: PublishKind): string[] {
  const before = new Map((live?.tag ?? []).map((tag) => [tag.tagId!, tag]));
  const after = version.tag ?? [];
  const afterIds = new Set(after.map((tag) => tag.tagId));
  const changes = listChanges(live, version, managed, ALL_KINDS);
  const differs = (tag: Tag) => testedFingerprint(live!, tag.tagId!) !== testedFingerprint(version, tag.tagId!);
  const added = after.filter((tag) => !before.has(tag.tagId!) && tag.paused !== true);
  const changed = after.filter(
    (tag) => before.has(tag.tagId!) && tag.paused !== true && (differs(tag) || before.get(tag.tagId!)!.paused === true)
  );
  const removed = [...before.values()].filter((tag) => !afterIds.has(tag.tagId));
  const addedPaused = after.filter((tag) => !before.has(tag.tagId!) && tag.paused === true);
  const stopped = [
    ...removed.filter((tag) => tag.paused !== true),
    ...after.filter((tag) => tag.paused === true && before.has(tag.tagId!) && before.get(tag.tagId!)!.paused !== true),
  ];
  const others = changes.filter(
    (item) =>
      item.type !== 'tag' &&
      (item.travelsAlone || item.change === 'removed' || !['trigger', 'variable'].includes(item.type))
  );
  // Las plantillas y las variables integradas las agrega el propio plugin; estas piezas, no.
  const isForeign = others.some(
    (item) => !item.managed && ['trigger', 'variable', 'zone', 'gtagConfig'].includes(item.type)
  );
  // Un cambio de nombre no altera lo que se mide, pero la persona tiene que verlo.
  const renamed = after.filter(
    (tag) =>
      before.has(tag.tagId!) &&
      nameOf(before.get(tag.tagId!)!) !== nameOf(tag) &&
      !changed.includes(tag) &&
      !stopped.includes(tag)
  );
  const known = destinations(live);
  const fresh = [...destinations(version)].filter((id) => !known.has(id));
  // Una versión preparada ya comprobó el QA de lo que gestiona el plugin; lo demás no pasó por él.
  const untested = kind === 'prepared' ? [...added, ...changed].filter((tag) => !managed.has(`tag:${tag.tagId}`)) : [];
  // El que vincula conversiones no envía nada, así que no pasa por una prueba.
  const tested = [...added, ...changed].filter((tag) => tag.type !== LINKER_TYPE);
  const qa =
    kind === 'published-before'
      ? 'Ya publicada'
      : kind === 'unknown'
        ? 'Sin probar'
        : addedPaused.length + stopped.length + untested.length > 0 || isForeign
          ? 'Con pendientes'
          : tested.length > 0
            ? 'Aprobado'
            : 'No hay eventos que probar';
  const rows: Array<[string, string[], number?]> = [
    ['Agrega', added.map(nameOf)],
    ['Cambia', changed.map(nameOf)],
    ['Quita', removed.map(nameOf)],
    ['Renombra', renamed.map((tag) => `${nameOf(before.get(tag.tagId!)!)} → ${nameOf(tag)}`)],
    ['Queda en pausa', addedPaused.map(nameOf)],
    // Es el único aviso antes de que se apague en el sitio: no se recorta.
    ['Deja de medir', stopped.map(nameOf), stopped.length],
    ['También cambia', others.map((item) => (item.change === 'removed' ? `se quita ${item.name}` : item.name))],
    ['Destinos nuevos', fresh, 20],
    ['Cambian sin probar', untested.map(nameOf)],
  ];
  const lines = rows
    .filter(([, names]) => names.length > 0)
    .map(([label, names, max]) => `${label}: ${nameList(names, max)}`);
  return [...(lines.length > 0 ? lines : ['No cambia ningún tag.']), `QA: ${qa}`];
}

const siteOf = (baseUrl: string | null | undefined, fallback: string) => {
  try {
    return baseUrl ? new URL(baseUrl).host : fallback;
  } catch {
    return fallback;
  }
};

const refOf = ({ propertyAlias, containerVersionId }: VersionRef): VersionRef => ({
  propertyAlias,
  containerVersionId,
});
const reasonOf = (error: unknown) => (error instanceof AppError ? error.message : 'GTM no respondió como se esperaba.');

/** Lee y comprueba una versión. Lanza si no se puede publicar. */
async function inspect(ref: VersionRef, property: GtmPropertyRecord, live: Version | null): Promise<Candidate> {
  const { propertyAlias, containerVersionId } = ref;
  if (live?.containerVersionId === containerVersionId)
    throw new AppError('VALIDATION_ERROR', `La versión ${containerVersionId} ya es la publicada.`);
  const version = await getGtmClient().getVersion(property, containerVersionId);
  if (version.name?.startsWith(QA_VERSION_PREFIX)) {
    throw new AppError(
      'VALIDATION_ERROR',
      'Esa versión se creó solo para probar y tiene cambios sin aprobar, así que no se publica. Prepara una versión con lo aprobado.'
    );
  }
  if (!version.fingerprint)
    throw new AppError(
      'GTM_API_ERROR',
      'GTM no entregó lo necesario para comprobar que la versión no cambió, así que no se publicó. Vuelve a intentarlo en unos minutos.'
    );
  const state = propertyState(propertyAlias);
  const kind: PublishKind = state.publications.some((item) => item.containerVersionId === containerVersionId)
    ? 'published-before'
    : state.preparedVersions.some((item) => item.containerVersionId === containerVersionId)
      ? 'prepared'
      : 'unknown';
  // Una aprobación de QA pudo vencer desde que se preparó.
  if (kind === 'prepared') await assertVersionIsPublishable(propertyAlias, version);
  const isRollback = live !== null && Number(containerVersionId) < Number(live.containerVersionId);
  return {
    ...ref,
    property,
    version,
    live,
    kind,
    isRollback,
    lines: describe(live, version, await managedKeys(propertyAlias), kind),
  };
}

/** Publica una y comprueba que GTM la sirva. No lanza: lo que pasó se cuenta. */
async function publishOne(
  item: Candidate
): Promise<{ done: PublishedVersion; warning?: string } | { reason: string; unconfirmed: boolean }> {
  const { propertyAlias, containerVersionId, property, version } = item;
  try {
    const now = await readLiveVersion(propertyAlias);
    if (now?.containerVersionId !== item.live?.containerVersionId) {
      return {
        reason: `Lo publicado cambió mientras confirmabas: ahora es la versión ${now?.containerVersionId ?? 'ninguna'}. No se publicó.`,
        unconfirmed: false,
      };
    }
    if (item.kind === 'prepared') await assertVersionIsPublishable(propertyAlias, version);
  } catch (error) {
    return { reason: reasonOf(error), unconfirmed: false };
  }
  let failure: unknown;
  try {
    await callStape('publish', 'gtm', 'gtm_version_write', {
      action: 'publish',
      accountId: property.accountId,
      containerId: property.containerId,
      containerVersionId,
      fingerprint: version.fingerprint!,
    });
  } catch (error) {
    // La respuesta pudo perderse después de publicar: decide lo que sirve GTM.
    failure = error;
  }
  let live: Version | null;
  let previous: Awaited<ReturnType<typeof syncPublished>>['previous'];
  try {
    ({ live, previous } = await syncPublished(propertyAlias));
  } catch (error) {
    return {
      reason: `No se pudo comprobar si quedó publicada: ${reasonOf(failure ?? error)} Revísalo en Google Tag Manager.`,
      unconfirmed: true,
    };
  }
  if (live?.containerVersionId !== containerVersionId) {
    const cause = failure ? reasonOf(failure) : 'GTM no confirmó la publicación.';
    const current = live ? `publicada la versión ${live.containerVersionId}` : 'sin nada publicado';
    // Sin respuesta, GTM puede terminar de publicarla después de esta lectura.
    const unconfirmed = failure instanceof UnansweredError;
    return { reason: `${cause} ${unconfirmed ? 'Por ahora sigue' : 'Sigue'} ${current}.`, unconfirmed };
  }
  let warning: string | undefined;
  try {
    updatePropertyState(propertyAlias, (draft) => {
      const last = draft.publications.at(-1);
      if (last?.containerVersionId === containerVersionId) last.viaPlugin = true;
    });
  } catch {
    // Ya está en el sitio: un fallo al anotarlo no puede esconderlo.
    warning = `La versión ${containerVersionId} de ${propertyAlias} quedó publicada, pero no se pudo anotar en el historial.`;
  }
  return {
    warning,
    done: {
      propertyAlias,
      containerVersionId,
      name: version.name ?? null,
      previous: previous && { containerVersionId: previous.containerVersionId, name: previous.versionName },
      kind: item.kind,
      isRollback: item.isRollback,
    },
  };
}

export async function publishVersions(
  versions: readonly VersionRef[],
  {
    ask,
    firstWrites,
    operation = {},
  }: {
    ask: (question: Question) => Promise<unknown>;
    firstWrites?: (...aliases: string[]) => Promise<FirstWrites | null>;
    operation?: Operation;
  }
): Promise<PublishResult> {
  // Una propiedad quitada o que no existe queda fuera; las demás siguen.
  const connected = await Promise.allSettled(versions.map((item) => assertConnected(item.propertyAlias)));
  const unavailable = connected.flatMap((result, index) =>
    result.status === 'rejected' ? [{ index, error: result.reason as unknown }] : []
  );
  const requested = versions;
  versions = requested.filter((_item, index) => connected[index]!.status === 'fulfilled');
  if (versions.length === 0 && unavailable.length === 1) throw unavailable[0]!.error;
  return withPropertyLocks(
    versions.map((item) => item.propertyAlias),
    async () => {
      const properties = await Promise.all(versions.map((item) => getProperty(item.propertyAlias)));
      if (
        new Set(properties.map((property) => `${property.accountId}/${property.containerId}`)).size !== versions.length
      ) {
        throw new AppError(
          'VALIDATION_ERROR',
          'Hay dos versiones del mismo contenedor. Publica una sola por contenedor.'
        );
      }
      operation.progress?.(0, versions.length, 'Revisando las versiones');
      const lives = await Promise.allSettled(versions.map((item) => readLiveVersion(item.propertyAlias)));
      const isAnyRollback = versions.some((item, index) => {
        const live = lives[index]!;
        return (
          live.status === 'fulfilled' &&
          live.value !== null &&
          Number(item.containerVersionId) < Number(live.value.containerVersionId)
        );
      });
      if (versions.length > 1 && isAnyRollback) {
        throw new AppError(
          'VALIDATION_ERROR',
          'Volver a una versión anterior va de una en una, sin publicar otras a la vez.'
        );
      }
      const inspected = await Promise.allSettled(
        versions.map((item, index) => {
          const live = lives[index]!;
          return live.status === 'fulfilled'
            ? inspect(refOf(item), properties[index]!, live.value)
            : Promise.reject(live.reason);
        })
      );
      operation.signal?.throwIfAborted();
      const ready = inspected.flatMap((result) => (result.status === 'fulfilled' ? [result.value] : []));
      const rejected = inspected.flatMap((result, index) =>
        result.status === 'rejected' ? [{ index, error: result.reason as unknown }] : []
      );
      const excluded = [
        ...rejected.map(({ index, error }) => ({ ...refOf(versions[index]!), reason: reasonOf(error) })),
        ...unavailable.map(({ index, error }) => ({ ...refOf(requested[index]!), reason: reasonOf(error) })),
      ];
      if (ready.length === 0) {
        if (rejected.length === 1 && unavailable.length === 0) throw rejected[0]!.error;
        throw new AppError(
          'VALIDATION_ERROR',
          `No se publicó nada. ${excluded.map((item) => `${item.propertyAlias}, versión ${item.containerVersionId}: ${item.reason}`).join(' ')}`
        );
      }

      const all = await listProperties();
      const siteName = (property: GtmPropertyRecord) => siteOf(property.baseUrl, containerLabel(property));
      // Con dos contenedores en el mismo sitio, el sitio solo no dice cuál se publica.
      const where = (property: GtmPropertyRecord) => {
        const site = siteName(property);
        const isShared = all.some((other) => other.alias !== property.alias && siteOf(other.baseUrl, '') === site);
        return isShared && site !== containerLabel(property) ? `${site} (${containerLabel(property)})` : site;
      };
      const title = (property: GtmPropertyRecord, id: string) =>
        `${siteName(property)} · ${containerLabel(property)} · versión ${id}`;
      const [first] = ready;
      const isRollback = first!.isRollback;
      const question =
        ready.length > 1
          ? `¿Publicar ${ready.length} versiones?`
          : `¿${isRollback ? 'Volver a' : 'Publicar'} la versión ${first!.containerVersionId} en ${where(first!.property)}?`;
      // Si además es lo primero que el plugin cambia ahí, se confirma en el mismo diálogo.
      const permission = await firstWrites?.(...ready.map((item) => item.property.alias));
      await ask({
        message: [
          question,
          ...ready.map((item) => [title(item.property, item.containerVersionId), ...item.lines].join('\n')),
          ...rejected.map(
            ({ index }, position) =>
              `No se publica ${title(properties[index]!, versions[index]!.containerVersionId)}: ${dialogText(excluded[position]!.reason, 200)}`
          ),
          ...excluded
            .slice(rejected.length)
            .map(
              (item) =>
                `No se publica ${dialogText(item.propertyAlias, 80)}, versión ${item.containerVersionId}: ${dialogText(item.reason, 200)}`
            ),
          ...(permission ? [permission.text] : []),
        ].join('\n\n'),
        confirm: isRollback ? 'Sí, volver' : ready.length > 1 ? 'Sí, publicar todo' : 'Sí, publicar',
      });
      permission?.save();
      operation.signal?.throwIfAborted();

      const published: PublishedVersion[] = [];
      let failed: PublishResult['failed'] = null;
      const unrecorded: string[] = [];
      for (const [index, item] of ready.entries()) {
        if (failed || operation.signal?.aborted) break;
        operation.progress?.(index, ready.length, 'Publicando');
        const outcome = await publishOne(item);
        if ('done' in outcome) {
          published.push(outcome.done);
          if (outcome.warning) unrecorded.push(outcome.warning);
        } else failed = { ...refOf(item), ...outcome };
      }
      operation.progress?.(ready.length, ready.length, failed ? 'Publicación detenida' : 'Publicadas');
      const attempted = published.length + (failed ? 1 : 0);
      return {
        published,
        failed,
        excluded,
        notAttempted: ready.slice(attempted).map(refOf),
        warnings: [
          ...unrecorded,
          ...(published.length > 0 ? ['Los sitios tardan unos minutos en recibir la versión nueva.'] : []),
          ...(published.some((item) => item.isRollback)
            ? ['El workspace no cambió: los cambios que causaron el problema siguen ahí hasta corregirlos.']
            : []),
          ...published
            .filter((item) => item.kind === 'unknown')
            .map(
              (item) =>
                `La versión ${item.containerVersionId} de ${item.propertyAlias} no pasó por el QA del plugin: pruébala en el sitio.`
            ),
        ],
      };
    },
    { signal: operation.signal }
  );
}
