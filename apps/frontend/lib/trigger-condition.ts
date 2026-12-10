/**
 * Condición legible de un trigger de GTM — para el modal de detalle del tag
 * (entity-detail-modal.tsx, compartido entre Pendientes y Aprobación), que
 * muestra "Variable → operador → valor" igual que la referencia visual
 * (plantilla-ui-pendientes.htm).
 *
 * Fuente real: `trigger.raw.filter` (o `customEventFilter` para triggers de
 * tipo evento personalizado) es `Schema$Condition[]` de la API de GTM —
 * confirmado contra `googleapis/.../tagmanager/v2.d.ts`: `{ type, parameter:
 * [{key:'arg0', value}, {key:'arg1', value}] }`. `arg0` siempre referencia
 * una variable (`{{...}}`, documentado por la propia API), `arg1` es el
 * literal contra el que compara. Solo se usa la PRIMERA condición — un
 * trigger con varias (AND implícito en GTM) muestra la principal, no todas;
 * suficiente para el contexto del modal, no para reconstruir el trigger.
 *
 * Sin `filter` ni `customEventFilter` (ej. un CLICK simple, sin condición
 * extra) → `null`. Nunca se inventa una condición que no está en el `raw`.
 */

const OPERATOR_LABEL: Record<string, string> = {
  CONTAINS: 'contiene',
  EQUALS: 'es igual a',
  STARTS_WITH: 'empieza con',
  ENDS_WITH: 'termina con',
  MATCH_REGEX: 'coincide con el patrón',
  CSS_SELECTOR: 'el selector CSS coincide con',
  GREATER: 'es mayor que',
  GREATER_OR_EQUAL: 'es mayor o igual que',
  LESS: 'es menor que',
  LESS_OR_EQUAL: 'es menor o igual que',
};

const AGENT_PREFIX = '[Agent] ';
const VARIABLE_TEMPLATE = /^\{\{([^}]+)\}\}$/;

function stripAgentPrefix(name: string): string {
  return name.startsWith(AGENT_PREFIX) ? name.slice(AGENT_PREFIX.length) : name;
}

export interface TriggerCondition {
  variable: string;
  operatorLabel: string;
  value: string;
}

interface ConditionParameter {
  key?: string;
  value?: string;
}

interface Condition {
  type?: string;
  parameter?: ConditionParameter[];
}

function firstCondition(raw: unknown): Condition | null {
  const record = raw as { filter?: Condition[]; customEventFilter?: Condition[] } | undefined;
  const list = record?.filter?.length ? record.filter : record?.customEventFilter;
  return list?.[0] ?? null;
}

export function describeTriggerCondition(raw: unknown): TriggerCondition | null {
  const condition = firstCondition(raw);
  if (!condition?.parameter) return null;

  const arg0 = condition.parameter.find((param) => param.key === 'arg0')?.value;
  const arg1 = condition.parameter.find((param) => param.key === 'arg1')?.value;
  if (!arg0 || arg1 === undefined) return null;

  const variableMatch = arg0.trim().match(VARIABLE_TEMPLATE);
  const variable = variableMatch ? stripAgentPrefix(variableMatch[1].trim()) : arg0;

  return {
    variable,
    operatorLabel: OPERATOR_LABEL[condition.type ?? ''] ?? condition.type ?? 'cumple la condición',
    value: arg1,
  };
}
