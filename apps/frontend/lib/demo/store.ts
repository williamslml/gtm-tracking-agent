/**
 * Estado en memoria del sandbox, compartido por todos los manejadores de rutas del demo.
 *
 * `state` y `demoPlatforms` se exportan con `let`: los módulos que los importan
 * ven siempre el valor vigente (enlace vivo de ES modules), así que reasignarlos
 * en `resetDemoStore` llega a todos los manejadores sin pasar referencias a mano.
 * Solo este módulo puede reasignarlos.
 */
import type { PlatformConsent } from '../../hooks/use-platform-consents';
import { type DemoState, seedState } from '../demo-seed';

export let state: DemoState = seedState();

/** Plataformas de destino agregadas en el sandbox, por propiedad. */
export let demoPlatforms: Record<string, PlatformConsent[]> = {};

/** Vuelve a sembrar el estado en memoria (lo llama `resetDemoData`). */
export function resetDemoStore(): void {
  state = seedState();
  demoPlatforms = {};
}
