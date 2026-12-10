/**
 * Política de en qué propiedad crear cada tipo de tag, por organización —
 * ver DATABASE.md/schema.ts (`tag_placement_policies` +
 * `tag_placement_policy_pairs`) y ARCHITECTURE.md sección 12.5. Solo tiene
 * efecto real cuando `mode='split_by_type'`; el chat
 * (`apps/backend/src/ai/chat.ts`, `buildSystemPrompt`) la usa para decirle
 * al modelo dónde crear Custom HTML vs. plantillas/triggers sin que el
 * usuario tenga que repetirlo cada vez.
 *
 * Con `split_by_type` la organización configura N pares de propiedades (solo
 * pueden haber 2 activas a la vez, pero puede haber varios pares para
 * contenedores que agregue después): cada par asigna una propiedad al rol
 * Custom HTML y otra al rol plantillas/triggers. La validación garantiza que
 * cada par tenga ambas propiedades, distintas entre sí, y que ningún alias
 * se repita entre pares (cada propiedad tiene un solo rol).
 */
import { asc, eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { tagPlacementPolicies, tagPlacementPolicyPairs } from '../db/schema.js';
import { AppError } from '../lib/errors.js';
import { getContainerRole, setContainerRole, type ContainerRole } from './container-roles.js';

export type TagPlacementMode = 'independent' | 'split_by_type';

export interface TagPlacementPair {
  customHtmlProperty: string;
  listenerProperty: string;
}

export interface TagPlacementPolicy {
  mode: TagPlacementMode;
  pairs: TagPlacementPair[];
}

const DEFAULT_POLICY: TagPlacementPolicy = { mode: 'independent', pairs: [] };

/** Sin fila todavía (nunca se configuró) → 'independent' por default, no hace falta insertarla de antemano. */
export async function getTagPlacementPolicy(organizationId: string): Promise<TagPlacementPolicy> {
  const [row] = await db
    .select()
    .from(tagPlacementPolicies)
    .where(eq(tagPlacementPolicies.organizationId, organizationId));
  if (!row) return DEFAULT_POLICY;

  const pairs = await db
    .select()
    .from(tagPlacementPolicyPairs)
    .where(eq(tagPlacementPolicyPairs.organizationId, organizationId))
    .orderBy(asc(tagPlacementPolicyPairs.position));

  return {
    mode: row.mode as TagPlacementMode,
    pairs: pairs.map((p) => ({
      customHtmlProperty: p.customHtmlProperty ?? '',
      listenerProperty: p.listenerProperty ?? '',
    })),
  };
}

export async function setTagPlacementPolicy(
  organizationId: string,
  input: { mode: TagPlacementMode; pairs?: TagPlacementPair[] },
  confirmedBy = 'tag_placement_policy_pairs'
): Promise<TagPlacementPolicy> {
  const pairs = input.mode === 'independent' ? [] : (input.pairs ?? []);

  if (input.mode === 'split_by_type') {
    if (pairs.length === 0) {
      throw new AppError('VALIDATION_ERROR', 'La separación por tipo de tag necesita al menos un par de propiedades.');
    }
    const seen = new Set<string>();
    for (const [index, pair] of pairs.entries()) {
      if (!pair.customHtmlProperty || !pair.listenerProperty) {
        throw new AppError(
          'VALIDATION_ERROR',
          `Al par ${index + 1} le falta una de sus dos propiedades.`
        );
      }
      if (pair.customHtmlProperty === pair.listenerProperty) {
        throw new AppError(
          'VALIDATION_ERROR',
          `En el par ${index + 1}, las dos propiedades tienen que ser distintas.`
        );
      }
      for (const alias of [pair.customHtmlProperty, pair.listenerProperty]) {
        if (seen.has(alias)) {
          throw new AppError(
            'VALIDATION_ERROR',
            'Una propiedad no puede repetirse entre pares.'
          );
        }
        seen.add(alias);
      }
    }
  }

  db.transaction((tx) => {
    tx.insert(tagPlacementPolicies)
      .values({ organizationId, mode: input.mode, updatedAt: new Date() })
      .onConflictDoUpdate({
        target: tagPlacementPolicies.organizationId,
        set: { mode: input.mode, updatedAt: new Date() },
      })
      .run();

    tx.delete(tagPlacementPolicyPairs).where(eq(tagPlacementPolicyPairs.organizationId, organizationId)).run();

    if (pairs.length > 0) {
      tx.insert(tagPlacementPolicyPairs)
        .values(
          pairs.map((pair, position) => ({
            organizationId,
            position,
            customHtmlProperty: pair.customHtmlProperty,
            listenerProperty: pair.listenerProperty,
          }))
        )
        .run();
    }
  });

  await syncPairsIntoContainerRoles(pairs, confirmedBy);
  return getTagPlacementPolicy(organizationId);
}

/**
 * Los pares son la forma anterior de decir lo mismo que los roles
 * (container-roles.ts, la fuente de verdad): guardar un par confirma
 * constructor y tracking y la relación entre ambos, conservando el alcance
 * que ya tuviera cada uno. Pasar a `independent` no borra roles: se editan en
 * el detalle de cada propiedad.
 */
async function syncPairsIntoContainerRoles(pairs: TagPlacementPair[], confirmedBy: string): Promise<void> {
  // Se suma el rol del par a los que ya tuviera (los roles no son exclusivos).
  const withRole = (roles: ContainerRole[], role: ContainerRole): ContainerRole[] => [...new Set([...roles, role])];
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
