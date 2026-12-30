/**
 * Validación mínima del `EventConfig` antes de gastar una sesión de Playwright.
 *
 * El SDK no lanza ningún error ante una configuración incompleta: `registerEvent` guarda el objeto y el
 * motor nunca dispara (`_registerSingleTrigger` no hace nada útil sin `selector`), y `dispatch()` aborta
 * en silencio si `name` no es un string válido. Sin esta comprobación, el resultado sería un timeout que
 * no dice que el problema es la configuración.
 *
 * No reemplaza el esquema completo de `sdk/README.md`: solo exige lo que el SDK necesita para que el
 * evento pueda dispararse.
 */

/** Mismos triggers delegados que el SDK (`DELEGATABLE_TRIGGERS`): sin `selector` nunca pueden dispararse. */
const DELEGATABLE_TRIGGERS = [
  'click',
  'change',
  'submit',
  'pointerdown',
  'form-submit',
  'focusin',
  'focusout',
  'input',
  'keydown',
  'mouseover',
  'copy',
  'paste',
];
/** Señales que observan un elemento: también lo necesitan. */
const NEEDS_SELECTOR = [
  ...DELEGATABLE_TRIGGERS,
  'element-visible',
  'element-removed',
  'attribute-change',
  'text-change',
  'visible-time',
];

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '';
}

/** Devuelve el problema a mostrar, o `null` si el config tiene lo mínimo para correr. */
export function describeEventConfigProblem(eventConfig: Record<string, unknown> | undefined): string | null {
  if (!eventConfig || typeof eventConfig !== 'object') {
    return 'El EventConfig está vacío: el SDK necesita al menos id, name, trigger y selector.';
  }

  const steps = Array.isArray(eventConfig.steps) ? (eventConfig.steps as Array<Record<string, unknown>>) : null;
  const missing: string[] = [];
  if (!isNonEmptyString(eventConfig.id)) missing.push('id');
  if (!isNonEmptyString(eventConfig.name)) missing.push('name');
  // Un evento con pasos no lleva un trigger propio: cada paso tiene el suyo.
  if (!steps && !Array.isArray(eventConfig.triggers) && !isNonEmptyString(eventConfig.trigger)) missing.push('trigger');
  if (missing.length > 0) {
    return `El EventConfig está incompleto: falta ${missing.join(', ')} (el nombre lo deriva el SDK del campo "name"; "id" es el identificador del evento en el motor).`;
  }

  if (steps) {
    if (steps.length === 0) return 'El EventConfig tiene "steps" vacío: un flujo necesita al menos un paso.';
    for (const [index, step] of steps.entries()) {
      if (!step || !isNonEmptyString(step.trigger)) return `El paso ${index + 1} del flujo no tiene "trigger".`;
      if (NEEDS_SELECTOR.includes(step.trigger) && !isNonEmptyString(step.selector)) {
        return `El paso ${index + 1} del flujo usa el trigger "${step.trigger}" y necesita "selector": sin él nunca se cumple.`;
      }
    }
    return null;
  }

  if (!Array.isArray(eventConfig.triggers) && NEEDS_SELECTOR.includes(String(eventConfig.trigger))) {
    if (!isNonEmptyString(eventConfig.selector)) {
      return `El EventConfig está incompleto: el trigger "${String(eventConfig.trigger)}" necesita "selector": sin él el motor registra el evento pero nunca lo dispara, así que la capa de datos jamás lo recibe. Búscalo con browser_find_element.`;
    }
  }

  return null;
}
