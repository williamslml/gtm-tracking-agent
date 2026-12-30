/**
 * Política de en qué propiedad crear cada tipo de tag. Solo tiene efecto con `mode='split_by_type'`.
 *
 * Se configuran N pares de propiedades: cada par asigna una al rol Custom HTML y otra al de plantillas y
 * triggers. La validación garantiza que cada par tenga dos propiedades distintas y que ningún alias se
 * repita entre pares, porque cada propiedad tiene un solo rol.
 */
import { AppError } from '../lib/errors.js';
import { readState, updateState } from '../store/state.js';
import {
  findBuilderConflicts,
  getContainerRole,
  listContainerRoles,
  setContainerRole,
  type ContainerRole,
} from './container-roles.js';
import { getProperty } from './client.js';
import { publishedSdkWarnings } from './tracking-sdk-hub.js';

export type TagPlacementMode = 'independent' | 'split_by_type';

export interface TagPlacementPair {
  customHtmlProperty: string;
  listenerProperty: string;
}

export interface TagPlacementPolicy {
  mode: TagPlacementMode;
  pairs: TagPlacementPair[];
}

export async function getTagPlacementPolicy(): Promise<TagPlacementPolicy> {
  return readState().tagPlacement;
}

export async function setTagPlacementPolicy(
  input: { mode: TagPlacementMode; pairs?: TagPlacementPair[] },
  confirmedBy: string
): Promise<TagPlacementPolicy & { warnings: string[] }> {
  const pairs = input.mode === 'independent' ? [] : (input.pairs ?? []);

  if (input.mode === 'split_by_type') {
    if (pairs.length === 0) {
      throw new AppError('VALIDATION_ERROR', 'La separación por tipo de tag necesita al menos un par de propiedades.');
    }
    const seen = new Set<string>();
    for (const [index, pair] of pairs.entries()) {
      if (!pair.customHtmlProperty || !pair.listenerProperty) {
        throw new AppError('VALIDATION_ERROR', `Al par ${index + 1} le falta una de sus dos propiedades.`);
      }
      if (pair.customHtmlProperty === pair.listenerProperty) {
        throw new AppError('VALIDATION_ERROR', `En el par ${index + 1}, las dos propiedades tienen que ser distintas.`);
      }
      for (const alias of [pair.customHtmlProperty, pair.listenerProperty]) {
        if (seen.has(alias)) {
          throw new AppError('VALIDATION_ERROR', 'Una propiedad no puede repetirse entre pares.');
        }
        seen.add(alias);
      }
    }
  }

  for (const alias of pairs.flatMap((pair) => [pair.customHtmlProperty, pair.listenerProperty]))
    await getContainerRole(alias);
  const known = await assertNoNewConflicts(pairs);
  updateState((state) => {
    state.tagPlacement = { mode: input.mode, pairs };
  });
  await syncPairsIntoContainerRoles(pairs, confirmedBy);
  const aliases = pairs.flatMap((pair) => [pair.customHtmlProperty, pair.listenerProperty]);
  return { ...(await getTagPlacementPolicy()), warnings: [...known, ...(await publishedSdkWarnings(aliases))] };
}

/**
 * En cada ruta puede haber un solo constructor. Si guardar los pares crea un choque, no se guarda nada; uno que
 * ya estaba confirmado sigue funcionando y se devuelve como aviso.
 */
async function assertNoNewConflicts(pairs: TagPlacementPair[]): Promise<string[]> {
  const builders = pairs.map((pair) => pair.customHtmlProperty);
  const clients = new Set(await Promise.all(builders.map(async (alias) => (await getProperty(alias)).client)));
  const known: string[] = [];
  for (const client of clients) {
    const records = await listContainerRoles(client);
    const before = findBuilderConflicts(records);
    const after = findBuilderConflicts(
      records.map((record) =>
        builders.includes(record.propertyAlias)
          ? { ...record, confirmed: true, roles: withRole(record.roles, 'builder') }
          : record
      )
    );
    const added = after.filter((conflict) => !before.includes(conflict));
    if (added.length > 0) throw new AppError('VALIDATION_ERROR', `No se guardó nada. ${added.join(' ')}`);
    known.push(...before);
  }
  return known;
}

/** Se suma el rol del par a los que ya tuviera (los roles no son exclusivos). */
const withRole = (roles: ContainerRole[], role: ContainerRole): ContainerRole[] => [...new Set([...roles, role])];

/**
 * La fuente de verdad son los roles (container-roles.ts): guardar un par confirma constructor y
 * tracking y la relación entre ambos, y conserva el alcance de cada uno. Pasar a `independent` no
 * borra roles: se cambian con gtm_confirm_container_roles.
 */
async function syncPairsIntoContainerRoles(pairs: TagPlacementPair[], confirmedBy: string): Promise<void> {
  for (const pair of pairs) {
    const current = await getContainerRole(pair.customHtmlProperty);
    await setContainerRole(
      pair.customHtmlProperty,
      { roles: withRole(current.roles, 'builder'), scope: current.scope, receivesFrom: current.receivesFrom },
      confirmedBy,
      { skipConflictCheck: true }
    );
  }
  for (const pair of pairs) {
    const current = await getContainerRole(pair.listenerProperty);
    await setContainerRole(
      pair.listenerProperty,
      {
        roles: withRole(current.roles, 'tracking'),
        scope: current.scope,
        receivesFrom: [...new Set([...current.receivesFrom, pair.customHtmlProperty])],
      },
      confirmedBy,
      { skipConflictCheck: true }
    );
  }
}
