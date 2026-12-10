import type { CatalogParameter } from './types';

export function parametersSummary(parameters: CatalogParameter[]): string {
  if (!parameters || parameters.length === 0) return '—';
  return parameters.map((parameter) => `${parameter.name} (${parameter.type})`).join(', ');
}

/** `undefined` como locale: usa el locale real del navegador de quien mira la pantalla, no un país hardcodeado (bug real encontrado en auditoría — Aprobación/Historial/Catálogo mostraban toda fecha en formato argentino sin importar quién la mirara). */
export function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

/** «1 día» / «N días». */
export function formatDays(days: number): string {
  return `${days} ${days === 1 ? 'día' : 'días'}`;
}
