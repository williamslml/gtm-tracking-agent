/** Texto para mostrar de un error: su mensaje si trae uno, si no el texto de respaldo. */
export function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}
