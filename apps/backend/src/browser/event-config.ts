/**
 * Validación mínima del `EventConfig` antes de gastar una sesión de
 * Playwright en Preview 1 (ver ARCHITECTURE.md 7.7/7.8).
 *
 * Por qué existe: el SDK no lanza ningún error ante un config incompleto —
 * `registerEvent` se guarda el objeto y el motor simplemente nunca dispara
 * (`_registerSingleTrigger` no hace nada útil sin `selector`), y `dispatch()`
 * aborta en silencio si `name` no es un string válido. El resultado, para el
 * modelo, era un `passed: false` con "page.waitForFunction: Timeout 5000ms
 * exceeded." — cierto pero inútil: no dice que el problema es el config
 * (hallazgo real 2026-09-16: el modelo mandó `{id, name, trigger}` sin
 * `selector` y reportó "un problema técnico" al usuario).
 *
 * Sin acceso al motor (corre en el sitio del cliente, no acá), esto no
 * reemplaza al schema completo de `sdk/README.md` — es solo el chequeo que
 * convierte ese timeout opaco en un mensaje accionable. Nunca inventa campos
 * que el modelo tenga que adivinar: solo exige lo que el SDK necesita para
 * que el evento pueda dispararse.
 */

/** Mismos triggers delegados que el SDK (`DELEGATABLE_TRIGGERS`): sin `selector` nunca pueden dispararse. */
const DELEGATABLE_TRIGGERS = ['click', 'change', 'submit', 'pointerdown', 'form-submit'];

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '';
}

/** Devuelve el problema a mostrar, o `null` si el config tiene lo mínimo para correr. */
export function describeEventConfigProblem(eventConfig: Record<string, unknown> | undefined): string | null {
  if (!eventConfig || typeof eventConfig !== 'object') {
    return 'El EventConfig está vacío: el SDK necesita al menos id, name, trigger y selector.';
  }

  const missing: string[] = [];
  if (!isNonEmptyString(eventConfig.id)) missing.push('id');
  if (!isNonEmptyString(eventConfig.name)) missing.push('name');
  if (!isNonEmptyString(eventConfig.trigger)) missing.push('trigger');
  if (missing.length > 0) {
    return `El EventConfig está incompleto: falta ${missing.join(', ')} (el nombre lo deriva el SDK del campo "name"; "id" es el identificador del evento en el motor).`;
  }

  if (!Array.isArray(eventConfig.triggers) && DELEGATABLE_TRIGGERS.includes(String(eventConfig.trigger))) {
    if (!isNonEmptyString(eventConfig.selector)) {
      return `El EventConfig está incompleto: el trigger "${String(eventConfig.trigger)}" necesita "selector" — sin él el motor registra el evento pero nunca lo dispara, así que el dataLayer jamás recibe nada (el selector real lo devuelve browser_find_element).`;
    }
  }

  return null;
}