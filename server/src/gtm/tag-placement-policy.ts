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
  planContainerRoles,
  type ContainerRole,
  type ContainerRoleInput,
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

/** Valida el cambio sin guardar nada: si algo no vale, la persona no llega a confirmarlo. */
export async function planTagPlacement(input: { mode: TagPlacementMode; pairs?: TagPlacementPair[] }) {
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

  const roles = await planPairRoles(pairs);
  const known = await assertNoNewConflicts(pairs);
  return { pairs, roles, known };
}

export async function setTagPlacementPolicy(
  input: { mode: TagPlacementMode; pairs?: TagPlacementPair[] },
  confirmedBy: string
): Promise<TagPlacementPolicy & { warnings: string[] }> {
  // Se valida todo antes de guardar: la política no queda activa con los roles a medias.
  const { pairs, roles, known } = await planTagPlacement(input);
  updateState((state) => {
    state.tagPlacement = { mode: input.mode, pairs };
  });
  await roles.save(confirmedBy);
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
 *
 * `scopes` va en el orden constructor, distribuidor de cada par.
 */
export async function planPairRoles(pairs: readonly TagPlacementPair[]) {
  const items: Array<{ alias: string; input: ContainerRoleInput }> = [];
  for (const { customHtmlProperty, listenerProperty } of pairs) {
    for (const [alias, role] of [
      [customHtmlProperty, 'builder'],
      [listenerProperty, 'tracking'],
    ] as const) {
      const current = await getContainerRole(alias);
      const receivesFrom =
        role === 'tracking' ? [...new Set([...current.receivesFrom, customHtmlProperty])] : current.receivesFrom;
      items.push({ alias, input: { roles: withRole(current.roles, role), scope: current.scope, receivesFrom } });
    }
  }
  // Los choques que ya estaban confirmados no impiden guardar: los nuevos los rechaza assertNoNewConflicts.
  return planContainerRoles(items, { skipConflictCheck: true });
}
