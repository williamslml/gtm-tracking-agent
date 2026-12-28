/**
 * Formato de `conventions.md`. El plugin reescribe solo lo que genera; «Correcciones» y «Alcance» son
 * de la persona y aquí solo se les agregan filas. Los títulos comunes llevan « · », que ningún nombre
 * de propiedad puede usar.
 */
import { parseTable, readSection } from '../store/markdown.js';
import { clientNotePath, noteHeader, readNote } from '../store/notes.js';

export const COMMON = 'Común · cliente';
export const CONFLICTS = 'Conflictos · cliente';
export const CORRECTIONS = 'Correcciones · cliente';
export const SCOPE = 'Alcance · cliente';
/** Reglas de una nota anterior: se conservan, sin la autoridad de una corrección. */
export const OLD_RULES = 'Reglas anteriores · cliente';
export const OLD_RULE_HEADERS = ['Fecha', 'Propiedad', 'Regla'];
export const ANALYSIS = 'Análisis · cliente';
export const eventsHeading = (alias: string) => `${alias} · eventos`;
export const ALL_PROPERTIES = 'todas';

export const CORRECTION_HEADERS = ['Fecha', 'Propiedad', 'Corrección', 'Motivo'];
export const SCOPE_HEADERS = ['Tipo', 'Valor'];

export const conventionsFile = (client: string) => clientNotePath(client, 'conventions');
export const conventionsTemplate = () =>
  noteHeader(
    'Convenciones',
    'Cómo etiqueta este cliente: nombres, estilo y de dónde salen los datos. Lo arma `/gtm-tracking:client-context` con lo publicado en GTM y lo que llega a GA4, y el plugin lo sigue al crear eventos nuevos. Las tablas se reescriben al volver a aprender. Lo que anotes en «Correcciones» no se toca y vale por encima de lo demás.'
  );

export function tableOf(text: string | null, heading: string): string[][] {
  return parseTable(readSection(text ?? '', heading) ?? '')?.rows ?? [];
}

export const readConventions = (client: string) => readNote(conventionsFile(client));

export interface ScopeChoices {
  /** ID interno de contenedores que la persona dijo que no son de este cliente. */
  containers: string[];
  ga4: string[];
  /** Propiedades del plugin que la persona dijo que son de pruebas, o de producción. */
  testing: string[];
  production: string[];
}

export const SCOPE_LABELS: Record<keyof ScopeChoices, string> = {
  containers: 'Contenedor descartado',
  ga4: 'GA4 descartada',
  testing: 'Entorno de pruebas',
  production: 'Producción',
};

export function scopeChoicesOf(text: string | null): ScopeChoices {
  const rows = tableOf(text, SCOPE);
  const of = (key: keyof ScopeChoices) =>
    rows.flatMap(([type = '', value = '']) => (type.trim().toLowerCase() === SCOPE_LABELS[key].toLowerCase() ? [value.trim().split(/\s/)[0] ?? ''] : [])).filter(Boolean);
  // Un nombre de propiedad puede tener espacios; los ID no.
  const names = (key: keyof ScopeChoices) =>
    rows.flatMap(([type = '', value = '']) => (type.trim().toLowerCase() === SCOPE_LABELS[key].toLowerCase() ? [value.trim()] : [])).filter(Boolean);
  return { containers: of('containers'), ga4: of('ga4'), testing: names('testing'), production: names('production') };
}

export interface Correction {
  date: string;
  /** null: vale para todas las propiedades del cliente. */
  propertyAlias: string | null;
  text: string;
  reason: string;
}

export function correctionsOf(text: string | null): Correction[] {
  return tableOf(text, CORRECTIONS).flatMap(([date = '', property = '', detail = '', reason = '']) =>
    detail.trim()
      ? [{ date: date.trim(), propertyAlias: !property.trim() || property.trim().toLowerCase() === ALL_PROPERTIES ? null : property.trim(), text: detail.trim(), reason: reason.trim() }]
      : []
  );
}

export interface AnalysisStamp {
  date: string;
  properties: string[];
  hosts: string[];
  containers: string[];
}

const list = (value: string) => value.split(/[·,]/).map((item) => item.trim()).filter(Boolean);

export function stampOf(text: string | null): AnalysisStamp | null {
  const rows = new Map(tableOf(text, ANALYSIS).map(([key = '', value = '']) => [key.trim(), value]));
  const date = rows.get('Analizado el')?.trim();
  if (!date) return null;
  return { date, properties: list(rows.get('Propiedades') ?? ''), hosts: list(rows.get('Hosts') ?? ''), containers: list(rows.get('Contenedores sin registrar') ?? '') };
}
