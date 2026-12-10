/**
 * Política de ubicación de tags del sandbox: la única configuración del demo que sobrevive a una recarga (localStorage).
 */
import type { TagPlacementPair, TagPlacementPolicy } from '../../hooks/use-tag-placement-policy';
import { state } from './store';

/** La única pieza del demo que sobrevive a una recarga de página: la política
 * de ubicación configura lo que el chat va a CREAR, así que es la que más
 * descoloca que se pierda. Se limpia en resetDemoData — volver a activar el
 * sandbox deja la demo fresca, mismo criterio que todo lo demás. */
export const DEMO_TAG_PLACEMENT_STORAGE_KEY = 'gtm-agent.demo.tagPlacementPolicy';

function readPersistedTagPlacementPolicy(): TagPlacementPolicy | null {
  if (typeof window === 'undefined') return null;
  try {
    const parsed = JSON.parse(
      window.localStorage.getItem(DEMO_TAG_PLACEMENT_STORAGE_KEY) ?? 'null'
    ) as Partial<TagPlacementPolicy> | null;
    if (parsed?.mode !== 'independent' && parsed?.mode !== 'split_by_type') return null;
    if (parsed.mode === 'independent') return { mode: 'independent', pairs: [] };
    return { mode: 'split_by_type', pairs: parsed.pairs as TagPlacementPair[] };
  } catch {
    return null;
  }
}

export function persistTagPlacementPolicy(policy: TagPlacementPolicy): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(DEMO_TAG_PLACEMENT_STORAGE_KEY, JSON.stringify(policy));
  } catch {
    // localStorage puede fallar (modo privado, cuota llena) — la demo sigue
    // funcionando con el estado en memoria de esa sesión.
  }
}

/** Política actual, hidratando desde localStorage si la recarga resembró la memoria. */
export function currentTagPlacementPolicy(): TagPlacementPolicy | null {
  if (!state.tagPlacementPolicy) {
    state.tagPlacementPolicy = readPersistedTagPlacementPolicy();
  }
  return state.tagPlacementPolicy;
}
