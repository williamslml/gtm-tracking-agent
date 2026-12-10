/**
 * Alcance del chat: línea canónica de fuera de alcance por contexto y telemetría de deriva (respuestas que debieron ser esa línea y no lo fueron).
 */
import { guardrailLog } from './guardrail-plain-language.js';

export type GuardrailContext = 'general' | 'monitoring';

// ---------------------------------------------------------------------------
// Líneas canónicas (sección 4.2 del plan) — ÚNICA fuente de la respuesta de
// rechazo, tanto la que el modelo lee en el prompt como la que el módulo
// devuelve en el bloqueo determinista de la capa 1. Si cambia el rechazo,
// cambia acá — nunca en dos lugares distintos.
// ---------------------------------------------------------------------------
export const GENERAL_OUT_OF_SCOPE_LINE = 'Solo puedo ayudarte con el seguimiento en GTM y las métricas de GA4.';

export const MONITORING_OUT_OF_SCOPE_LINE =
  'Solo puedo ayudarte con las métricas y la salud del seguimiento en Monitoreo. Para crear o modificar tags, usa el chat general.';

export function outOfScopeLineForContext(context: GuardrailContext): string {
  return context === 'monitoring' ? MONITORING_OUT_OF_SCOPE_LINE : GENERAL_OUT_OF_SCOPE_LINE;
}

// ---------------------------------------------------------------------------
// Telemetría no bloqueante de deriva (sección 5.3 del plan) — miss de la moda
// deseada cuando la respuesta no usa la línea canónica ni herramientas ni
// vocabulario del producto. Corre en `onEnd` de streamText, jamás bloquea.
// ---------------------------------------------------------------------------

export const PRODUCT_VOCABULARY_TERMS = [
  'tag',
  'trigger',
  'variable',
  'data layer',
  'datalayer',
  'evento',
  'catálogo',
  'catalogo',
  'workspace',
  'propiedad',
  'ga4',
  'monitoreo',
  'métrica',
  'metrica',
  'aprobación',
  'aprobacion',
  'pendiente',
  'qa',
  'preview',
  'conversión',
  'conversion',
  'vínculo',
  'vinculo',
  'sdk',
  'anomalía',
  'anomalia',
  'checkout',
] as const;

export type OutOfScopeMissReason = 'empty' | 'canonical_present' | 'tools_used' | 'product_topic' | 'out_of_scope';

export interface OutOfScopeMissDecision {
  miss: boolean;
  reason: OutOfScopeMissReason;
}

/**
 * ¿La respuesta del turno se desvió del foco del producto de forma sospechosa?
 * Considera 'miss' solo si: no es la línea canónica del contexto, no hubo tool
 * calls (avance de trabajo legítimo), y el texto no menciona vocabulario del
 * producto. Heurística deliberadamente permisiva — es una señal de calibración,
 * no un gate.
 */
export function evaluateOutOfScopeMiss(input: {
  context: GuardrailContext;
  text: string;
  toolCalls: number;
}): OutOfScopeMissDecision {
  const text = (input.text ?? '').trim();
  if (!text) return { miss: false, reason: 'empty' };
  const collapsed = text.toLowerCase().replace(/\s+/g, ' ');
  const canonical = outOfScopeLineForContext(input.context).toLowerCase().replace(/\s+/g, ' ');
  if (collapsed.includes(canonical)) return { miss: false, reason: 'canonical_present' };
  if (input.toolCalls > 0) return { miss: false, reason: 'tools_used' };
  if (PRODUCT_VOCABULARY_TERMS.some((term) => collapsed.includes(term))) return { miss: false, reason: 'product_topic' };
  return { miss: true, reason: 'out_of_scope' };
}

/** Log de telemetría de deriva (5.3) — solo cuando `evaluateOutOfScopeMiss` da miss. Incluye el texto RECORTADO del usuario, sin contenido sensible completo. */
export function logOutOfScopeMiss(input: { context: GuardrailContext; text: string; reason: OutOfScopeMissReason }): void {
  guardrailLog().warn(
    { event: 'out_of_scope.miss', context: input.context, reason: input.reason, userTextPreview: (input.text ?? '').trim().slice(0, 100) },
    'El chat se desvió del foco del producto sin tools ni vocabulario del producto'
  );
}
