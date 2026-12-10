/**
 * Pasos que le faltan a una cuenta nueva en este equipo: nombre, conexión con
 * Google y espacio. `id` es el correo normalizado de la cuenta.
 */
export type OnboardingStep = 'profile' | 'google' | 'space';

const prefix = 'onboarding.pending.';
const STEPS: readonly OnboardingStep[] = ['profile', 'google', 'space'];
const validId = (id: string) => !!id && id.length <= 320;

export function getOnboardingStep(id: string): OnboardingStep | null {
  if (!validId(id)) return null;
  try {
    const value = localStorage.getItem(`${prefix}${id}`);
    // Valores de versiones anteriores: '1' era el perfil pendiente.
    if (value === '1') return 'profile';
    return STEPS.includes(value as OnboardingStep) ? (value as OnboardingStep) : null;
  } catch { return null; }
}

export function setOnboardingStep(id: string, step: OnboardingStep): void {
  if (!validId(id)) return;
  try { localStorage.setItem(`${prefix}${id}`, step); } catch { /* La sesión puede continuar si el almacenamiento no está disponible. */ }
}

export const markOnboardingPending = (id: string, step: OnboardingStep = 'profile'): void => setOnboardingStep(id, step);

export const isOnboardingPending = (id: string): boolean => getOnboardingStep(id) !== null;

export function finishOnboarding(id: string): void {
  if (!validId(id)) return;
  try { localStorage.removeItem(`${prefix}${id}`); } catch { /* Se podrá completar de nuevo en la próxima apertura. */ }
}
