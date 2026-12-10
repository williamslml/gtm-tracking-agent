/**
 * Formulario guiado del primer mensaje del chat (pedido explícito del
 * usuario tras una sesión larga de diseño: "siempre asumamos que el usuario es
 * burro" — no sabe redactar un pedido de tracking, ni términos como
 * SPA/dispositivo/trigger). Lógica pura, separada del componente para poder
 * testearla sin renderizar nada — mismo criterio que
 * `lib/manual-pick-tool-result.ts`.
 *
 * Deliberadamente NO incluye campos para dispositivo ni tipo de sitio
 * (SPA/normal) — el modelo ya los infiere del lenguaje natural
 * (`CHAT_SYSTEM_PROMPT`, secciones "Alcance"/"SPA y responsive") o los
 * resuelve una herramienta (`browser_find_element`), y preguntárselos a
 * alguien no técnico no tiene buena respuesta posible. El tipo de
 * interacción y "se repite en varias páginas" (`repeatsAcrossPages`) SÍ son
 * campos — a diferencia de esos otros, cada uno se resuelve con una sola
 * selección (opción de lista o checkbox), sin pedirle al usuario que lo
 * redacte a mano.
 *
 * **Formato del mensaje (2026-09-18)**: `composeFirstMessage` escribe PROSA
 * (2 o 3 oraciones), no un volcado `campo: valor`, porque el volcado se leía
 * como un formulario y no como algo que una persona pediría (pedido explícito
 * del usuario: "se siente muy robótico"). La naturalidad sale de la
 * ESTRUCTURA del formulario, nunca de interpretar la frase libre del usuario:
 *
 * - La frase del usuario viaja intacta como primera oración, salvo cuando el
 *   texto coincide exactamente con una de nuestras plantillas de chip Y hay un
 *   tipo de interacción elegido: ahí sí se arma la oración activa ("el usuario
 *   hace clic en el botón "X""). Ante la mínima diferencia, manda su frase.
 * - Cada campo suma una cláusula; nada se reinterpreta ni se deduce.
 *
 * **Anclas que consume `CHAT_SYSTEM_PROMPT`** (no romper, ver el prompt del
 * chat y `docs`): las **URLs viajan literales** (son el alcance del trigger),
 * el **nombre del evento existente** y los **nombres de parámetros** se copian
 * tal cual (tienen que coincidir con Knowledge y con el vocabulario de datos),
 * se conserva la frase **"se repite en varias páginas del mismo tipo"**, y la
 * línea de destinos sigue siendo `Enviar a: <alias>` (la arma
 * `composeDestinationsLine`, no este módulo).
 */

/**
 * Plantillas editables debajo del campo de descripción — la única parte del
 * formulario que sigue siendo texto libre, porque no hay forma de convertir
 * "el botón que dice Comprar" en un desplegable. Cada plantilla trae
 * `[nombre]` como marcador a reemplazar; el componente selecciona ese
 * fragmento al precargar el textarea para que el usuario solo tenga que
 * empezar a tipear.
 *
 * `elementKind` es el tipo de elemento que representa el chip: el componente
 * lo guarda en el estado (y en el borrador) para poder armar la oración
 * activa sin parsear texto a ciegas, y `ELEMENT_NOUNS` lo traduce al
 * sustantivo que se usa en el mensaje.
 */
export interface DescriptionChip {
  label: string;
  template: string;
  elementKind: string;
}

export const DESCRIPTION_CHIPS: DescriptionChip[] = [
  { label: 'Botón', template: 'El botón [nombre] cuando le hacen clic', elementKind: 'boton' },
  { label: 'Formulario', template: 'El formulario de [nombre] cuando lo envían', elementKind: 'formulario' },
  { label: 'Banner', template: 'El banner de [nombre] cuando aparece en pantalla', elementKind: 'banner' },
  { label: 'Enlace', template: 'El enlace de [nombre] cuando le hacen clic', elementKind: 'link' },
  { label: 'Video', template: 'El video de [nombre] cuando lo reproducen', elementKind: 'video' },
  { label: 'Página', template: 'Cuando alguien visita la página de [nombre]', elementKind: 'pagina' },
  { label: 'Menú', template: 'El menú de [nombre] cuando lo abren', elementKind: 'menu' },
  { label: 'Modal', template: 'El modal de [nombre] cuando aparece', elementKind: 'modal' },
];

/** Sustantivo con el que se nombra el elemento en el mensaje, por tipo de chip. */
const ELEMENT_NOUNS: Record<string, string> = {
  boton: 'el botón',
  formulario: 'el formulario',
  banner: 'el banner',
  link: 'el enlace',
  video: 'el video',
  pagina: 'la página',
  menu: 'el menú',
  modal: 'el modal',
};

/**
 * Opciones de tipo de interacción — lenguaje llano, nunca los nombres
 * técnicos de trigger ('click'/'form-submit'/'element-visible'/'page-view')
 * que ya usa `CHAT_SYSTEM_PROMPT` internamente. "No estoy seguro" es una
 * opción real (no un placeholder): elegirla equivale a no responder, el
 * modelo sigue infiriendo el tipo del lenguaje natural como hace siempre.
 */
export const INTERACTION_TYPE_NOT_SURE = 'No estoy seguro';
export const INTERACTION_TYPE_OPTIONS: string[] = [
  'Un clic',
  'Se envía un formulario',
  'Aparece en pantalla',
  'Se carga la página',
  INTERACTION_TYPE_NOT_SURE,
];

/**
 * Verbo de la oración principal, por tipo de interacción. "No estoy seguro"
 * no tiene verbo a propósito: sin acción declarada, manda la frase del usuario
 * tal cual la escribió.
 */
const INTERACTION_TYPE_VERBS: Record<string, string> = {
  'Un clic': 'hace clic en',
  'Se envía un formulario': 'completa y envía',
  'Aparece en pantalla': 've aparecer',
  'Se carga la página': 'abre',
};

/**
 * El campo "Página" es obligatoriamente una URL real (pedido explícito) —
 * nunca una descripción en palabras: sin la URL exacta, el modelo tiene que
 * explorar el sitio para encontrar la página, lo que gasta turnos/tokens de
 * más. `http://`/`https://` obligatorio (nunca se asume el protocolo).
 */
export function isValidPageUrl(value: string): boolean {
  const trimmed = value.trim();
  if (!/^https?:\/\//i.test(trimmed)) return false;
  try {
    new URL(trimmed);
    return true;
  } catch {
    return false;
  }
}

/**
 * Un parámetro marcado en "Datos a capturar" — `fixedValue` es opcional: si
 * el usuario ya sabe que ese dato nunca cambia (ej. moneda siempre "USD"),
 * lo declara acá en vez de que el modelo intente extraerlo del DOM
 * (equivale a `source: 'fixed'` en el `EventConfig`, ver `CHAT_SYSTEM_PROMPT`).
 */
export interface ComposeFirstMessageParameter {
  name: string;
  fixedValue?: string;
}

export interface ComposeFirstMessageInput {
  /** Descripción libre de qué trackear. */
  description: string;
  /** URLs de las páginas donde está el elemento — al menos una (campo obligatorio del formulario, puede repetirse si el elemento vive en más de una página). */
  pages: string[];
  /** Nombre del evento de Knowledge elegido, si el usuario NO indicó "es un evento nuevo". */
  existingEventName?: string;
  /** Parámetros (evento existente) o tags libres (evento nuevo) que el usuario marcó/agregó, con su valor fijo opcional. */
  parameters?: ComposeFirstMessageParameter[];
  /** Una de `INTERACTION_TYPE_OPTIONS` — se omite del mensaje si no se eligió ninguna, o si se eligió "No estoy seguro" (no le suma nada al modelo). */
  interactionType?: string;
  /** Checkbox tildado — la página de ejemplo representa un tipo (ej. fichas de producto), no una página única. Evita pedirle al usuario que lo redacte a mano ("siempre asumamos que el usuario es burro"). */
  repeatsAcrossPages?: boolean;
  /** Dónde dentro de la página está el elemento (ej. "en el hero", "después del título Nuestros servicios") — ayuda a browser_find_element a desambiguar sin que el usuario tenga que dar un selector técnico. */
  locationReference?: string;
  /** Tipo de elemento del chip que el usuario usó (ver `DESCRIPTION_CHIPS`). Solo se usa para la oración activa; sin este dato, la frase del usuario manda. */
  elementKind?: string;
}

/** Saca el punto final (y espacios) para encadenar la frase con otra oración sin duplicar el punto. */
function stripTrailingPeriod(value: string): string {
  return value.trim().replace(/[.\s]+$/, '');
}

/** Cierra la oración con un punto, salvo que ya termine en un signo de cierre. */
function ensureSentenceEnd(value: string): string {
  return /[.!?:]$/.test(value) ? value : `${value}.`;
}

function capitalizeFirst(value: string): string {
  return value.length === 0 ? value : `${value[0].toUpperCase()}${value.slice(1)}`;
}

/**
 * La ubicación la escribe el usuario en lenguaje natural ("en el hero", "al
 * lado del menú", "después del título Nuestros servicios"). Para no producir
 * "en en el hero" ni "Está al lado del menú" mal armado, se detecta si ya
 * arranca con una preposición y, si no, se le agrega "en". También se
 * normaliza la mayúscula inicial de una preposición ("En el hero" → "en el
 * hero"), para que encaje igual al principio de una oración y en el medio.
 */
const PREPOSITION_START = /^(en|al|a la|a las|a los|del|de la|de las|de los|dentro|sobre|bajo|debajo|arriba|antes|después|al lado|junto|entre|tras|cerca|frente|fuera)\b/i;

function isPrepositionalPhrase(location: string): boolean {
  return PREPOSITION_START.test(location);
}

function locationWithPreposition(location: string): string {
  const lowered = isPrepositionalPhrase(location)
    ? `${location[0].toLowerCase()}${location.slice(1)}`
    : location;
  return isPrepositionalPhrase(lowered) ? lowered : `en ${lowered}`;
}

/**
 * El texto que quedó entre el prefijo y el sufijo de la plantilla tiene que
 * "parecer un nombre de elemento" para interpretarlo como tal. Enumeraciones
 * ("de compra y el de suscripción"), frases con otra cláusula ("cuando...") o
 * textos largos se rechazan: en esos casos manda la frase del usuario, nunca
 * una oración activa que nombre un elemento que no existe (regla del plan:
 * ante la mínima duda, no se interpreta).
 */
function looksLikeSingleElementName(name: string): boolean {
  return (
    name.length <= 60 &&
    !/[,;]/.test(name) &&
    !/\by el\b|\by la\b|\bo el\b|\bo la\b/i.test(name) &&
    !/\bcuando\b/i.test(name)
  );
}

/**
 * Interpretación ACOTADA del chip: si el texto es exactamente
 * `prefijo + nombre + sufijo` de la plantilla del chip que el usuario tocó
 * (con un nombre que pase `looksLikeSingleElementName`), devuelve el nombre y
 * el sustantivo. Ante cualquier diferencia — el usuario editó la frase,
 * agregó texto, borró el chip — no interpreta nada y el llamador usa la frase
 * verbatim. Nunca adivina.
 */
function parseChippedElement(
  description: string,
  elementKind: string | undefined
): { name: string; noun: string } | null {
  if (!elementKind) return null;
  const chip = DESCRIPTION_CHIPS.find((item) => item.elementKind === elementKind);
  const noun = ELEMENT_NOUNS[elementKind];
  if (!chip || !noun) return null;

  const [prefix, suffix] = chip.template.split('[nombre]');
  if (suffix === undefined) return null;
  if (!description.startsWith(prefix) || !description.endsWith(suffix)) return null;

  const name = description.slice(prefix.length, description.length - suffix.length).trim();
  if (!name || name.includes('[nombre]') || !looksLikeSingleElementName(name)) return null;
  return { name, noun };
}

/** URLs del mensaje: siempre literales (son el alcance del trigger). */
function formatPages(pages: string[]): string {
  if (pages.length === 1) return pages[0];
  if (pages.length === 2) return `${pages[0]} y en ${pages[1]}`;
  return `${pages.slice(0, -1).join(', ')} y ${pages[pages.length - 1]}`;
}

/** Lista en español: `a`, `a y b`, `a, b y c`. */
function joinWithY(items: string[]): string {
  if (items.length === 1) return items[0];
  return `${items.slice(0, -1).join(', ')} y ${items[items.length - 1]}`;
}

/**
 * Compone las respuestas del formulario en UN mensaje de texto natural (prosa
 * de 2 o 3 oraciones) — nunca un volcado de key:value, porque el modelo ya
 * sabe parsear prosa (es lo mismo que recibiría de un usuario que supiera
 * escribirlo bien de una) y porque el usuario LEE ese texto en el hilo.
 * Nunca cambia el contrato del chat: esto es puramente client-side, el
 * backend sigue recibiendo un mensaje de chat normal.
 */
export function composeFirstMessage(input: ComposeFirstMessageInput): string {
  const description = stripTrailingPeriod(input.description);
  const location = stripTrailingPeriod(input.locationReference ?? '');
  const pages = input.pages.map((page) => page.trim()).filter(Boolean);
  const sentences: string[] = [];

  // 1) Qué se mide: oración activa (chip + interacción) o la frase del usuario.
  const verb = input.interactionType ? INTERACTION_TYPE_VERBS[input.interactionType] : undefined;
  const element = parseChippedElement(description, input.elementKind);
  let locationUsedInFirstSentence = false;
  if (element && verb) {
    const lead = location ? `${capitalizeFirst(location)}, ` : '';
    locationUsedInFirstSentence = Boolean(location);
    // Sin ubicación, la oración arranca el mensaje: va en mayúscula. Con
    // ubicación adelante, "el usuario…" sigue en minúscula después de la coma.
    const action = `el usuario ${verb} ${element.noun} "${element.name}"`;
    sentences.push(`${lead}${lead ? action : capitalizeFirst(action)}.`);
  } else {
    sentences.push(ensureSentenceEnd(description));
  }

  // 2) Dónde: página(s) + "se repite" cuando corresponde.
  const pagesPart = formatPages(pages);
  const whereClause = location && !locationUsedInFirstSentence
    ? `${locationWithPreposition(location)}, en ${pagesPart}`
    : `en ${pagesPart}`;
  const repeats = input.repeatsAcrossPages ? ' y se repite en varias páginas del mismo tipo' : '';
  sentences.push(`Está ${whereClause}${repeats}.`);

  // 3) Cómo se registra: evento existente y/o datos a capturar.
  const parameters = (input.parameters ?? [])
    .map((parameter) => {
      const name = parameter.name.trim();
      const fixedValue = parameter.fixedValue?.trim();
      return fixedValue ? `${name} con el valor fijo "${fixedValue}"` : name;
    })
    .filter(Boolean);
  const event = input.existingEventName?.trim();
  if (event && parameters.length > 0) {
    sentences.push(`Se registra con el evento existente "${event}" y envía ${joinWithY(parameters)}.`);
  } else if (event) {
    sentences.push(`Se registra con el evento existente "${event}".`);
  } else if (parameters.length > 0) {
    sentences.push(`Envía ${joinWithY(parameters)}.`);
  }

  return sentences.join(' ');
}
