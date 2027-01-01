import type { QaStatus } from '../store/state.js';

/** Cómo se le dice a la persona el estado de una prueba. */
export const QA_STATUS_TEXT: Record<QaStatus, string> = {
  pending: 'Sin probar',
  approved: 'Aprobado',
  in_review: 'Con un problema por revisar',
  manual_required: 'No se pudo comprobar',
};
