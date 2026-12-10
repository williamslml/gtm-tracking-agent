/**
 * Arma el system prompt del chat general: propiedades activas, vocabulario de Knowledge, política de ubicación y reglas del primer turno.
 */
import { type PropertyRole } from '../access/property-access.js';
import { type ContainerRoleRecord, type ContainerScope } from '../gtm/container-roles.js';
import { type Knowledge, type ParameterType } from '../gtm/knowledge.js';
import { CHAT_SYSTEM_PROMPT, NATIVE_TAGGING_GUIDE } from './chat-prompt.js';
import { taggingStylesOf, type TaggingStyle } from '../gtm/tagging-style.js';

// Duplicado a propósito del label del frontend (`lib/knowledge-parameter-type.ts`)
// — son 5 entradas, no amerita compartir un paquete entre frontend/backend
// por esto. Nunca tipos de programación: ver el comentario de `type` en
// db/schema.ts.
const PARAMETER_TYPE_LABEL: Record<ParameterType, string> = {
  text: 'texto',
  number: 'número',
  currency: 'moneda',
  date: 'fecha',
  product_list: 'lista de productos',
};

// `isOptional` (propio de un par evento-parámetro, ver knowledge_event_parameters
// en db/schema.ts) solo aplica al listar los parámetros DE UN EVENTO — la
// lista plana de abajo (`knowledgeParamLines`) nunca lo pasa, porque ahí un
// parámetro todavía no está atado a ningún evento en particular.
function formatKnowledgeParameterLine(p: {
  name: string;
  type: ParameterType | null;
  description: string;
  isOptional?: boolean;
}): string {
  const tags = [p.type ? PARAMETER_TYPE_LABEL[p.type] : null, p.isOptional ? 'opcional' : null].filter(Boolean);
  return `${p.name}${tags.length ? ` (${tags.join(', ')})` : ''}: ${p.description}`;
}

/**
 * Corta la frase de ejemplo (todo desde "Ejemplo:" en adelante) SOLO del
 * texto que recibe el modelo en cada turno — nunca de lo que se guarda en
 * `knowledge_events`/muestra `knowledge-panel.tsx`, que sigue completo para
 * un humano. El ejemplo ayuda a una persona a entender el evento, pero no
 * le agrega nada al modelo para decidir si un evento ya existente encaja —
 * con 55 eventos sembrados (ver gtm/knowledge-seed.ts) esa frase repetida
 * es buena parte del peso evitable del bloque de Knowledge en el prompt.
 */
export function stripExampleSentence(description: string): string {
  const index = description.indexOf('Ejemplo:');
  return index === -1 ? description : description.slice(0, index).trim();
}

/** Bloque de Knowledge del prompt: vocabulario de eventos y parámetros de la organización. */
function buildKnowledgeLine(
  knowledge: Knowledge | undefined,
  isFirstTurn: boolean | undefined,
  selectedEventId: string | undefined
): string {
  // Vocabulario cerrado de eventos/parámetros de la organización (pedido
  // explícito, "Knowledge") — guía prescriptiva, independiente de lo que ya
  // se haya publicado (eso es `published_events_catalog`/`gtm_query_catalog`,
  // algo completamente distinto). Cada evento lista sus propios parámetros
  // asociados (pedido explícito: "un evento elige cuáles parámetros globales
  // lleva", mismo espíritu que un tracking plan real).
  //
  // El bloque de EVENTOS (nombre + descripción + parámetros — el más pesado,
  // hasta 55 entradas) se acota según el turno y el formulario — pedido
  // explícito 2026-09-15, "cada chat construye un solo evento":
  // - Turno 2 en adelante: nunca se manda — la conversación ya está anclada
  //   a un evento (ver la regla de "un evento por chat" más abajo), no hay
  //   nada más que decidir sobre cuál es.
  // - Turno 1 con `selectedEventId` (el formulario guiado ya lo resolvió,
  //   dato ESTRUCTURADO — nunca se infiere parseando el texto del mensaje):
  //   solo ese evento, completo — descripción entera y todos sus parámetros
  //   con su descripción entera, nada recortado (a diferencia del catálogo
  //   completo de abajo, que sí usa `stripExampleSentence`).
  // - Turno 1 sin `selectedEventId` (el usuario usó "Prefiero escribir
  //   directamente"): catálogo completo, porque ahí el modelo tiene que
  //   verificar por su cuenta si el pedido encaja con algo que ya existe.
  const selectedKnowledgeEvent = selectedEventId ? (knowledge?.events ?? []).find((e) => e.id === selectedEventId) : undefined;

  function formatKnowledgeEventLine(e: NonNullable<typeof selectedKnowledgeEvent>, description: string): string {
    // Evento sin parámetros asociados: en vez de prosa en la descripción
    // ("Evento simple; no requiere parámetros...", redundante), el prompt
    // lo dice de forma explícita y compartida — vale para cualquier evento,
    // sea del seed o creado después desde el panel.
    const paramsLine = e.parameters.length
      ? `\n  Parámetros: ${e.parameters.map(formatKnowledgeParameterLine).join('; ')}`
      : ' (sin parámetros)';
    return `- ${e.name}: ${description}${paramsLine}`;
  }

  const knowledgeEventLines = !isFirstTurn
    ? ''
    : selectedEventId
      ? (selectedKnowledgeEvent && formatKnowledgeEventLine(selectedKnowledgeEvent, selectedKnowledgeEvent.description)) || ''
      : (knowledge?.events ?? []).map((e) => formatKnowledgeEventLine(e, stripExampleSentence(e.description))).join('\n');
  const knowledgeParamLines = (knowledge?.parameters ?? [])
    .map((p) => `- ${formatKnowledgeParameterLine(p)}`)
    .join('\n');
  const knowledgeLine =
    knowledgeEventLines || knowledgeParamLines
      ? `\nVocabulario de eventos y parámetros de esta organización (úsalo como base para lo que crees, nunca inventes un evento o parámetro nuevo salvo que ninguno de estos encaje):\n${knowledgeEventLines ? `Eventos:\n${knowledgeEventLines}\n` : ''}${knowledgeParamLines ? `Parámetros disponibles en la organización (para reusar en eventos nuevos):\n${knowledgeParamLines}\n` : ''}`
      : '';
  return knowledgeLine;
}

/** Cómo se describe el alcance de un contenedor en el prompt. */
function describeScope(record: { scope: ContainerScope }): string {
  const host = record.scope.host ?? 'el sitio';
  if (record.scope.type === 'routes') return `de las rutas ${record.scope.routes.join(', ')} de ${host}`;
  if (record.scope.type === 'subdomain') return `del subdominio ${host}`;
  return `de todo ${host}`;
}

/**
 * Roles de los contenedores elegidos para esta conversación (ver
 * ARCHITECTURE.md 12.5 y gtm/container-roles.ts): dónde van los eventos
 * (constructor de la ruta) y dónde los tags de plataforma (el tracking que
 * recibe de ese constructor). Reemplaza a la política de pares 1:1.
 */
/** Qué se construye en un constructor según los estilos de etiquetado que admite. */
function builderEventsText(styles: TaggingStyle[]): string {
  const sdk = 'tags Custom HTML y el EventConfig del SDK';
  const native = 'la etiqueta de la plataforma disparada por un activador nativo de GTM, sin SDK ni Custom HTML';
  if (styles.includes('sdk') && styles.includes('native')) return `con el estilo sdk, ${sdk}; con el estilo native, ${native}`;
  return styles.includes('native') ? native : sdk;
}

function buildPlacementLine(
  containerRoles: ContainerRoleRecord[] | undefined,
  activePropertyAliases: string[] | undefined,
  activeProperties: Array<{ propertyAlias: string; taggingStyles?: TaggingStyle[] | null }> = []
): string {
  const active = (containerRoles ?? []).filter((record) => activePropertyAliases?.includes(record.propertyAlias));
  if (active.length === 0) return '';
  const lines = active.map((record) => {
    const name = `"${record.propertyAlias}"`;
    const styles = taggingStylesOf(activeProperties.find((p) => p.propertyAlias === record.propertyAlias) ?? {});
    if (!record.confirmed) {
      return `- ${name}: rol sin confirmar. No instales el SDK ni lo uses como constructor; si hace falta, pide al usuario que elija qué hace esta propiedad en su detalle.`;
    }
    const builds = record.roles.includes('builder');
    const sends = record.roles.includes('tracking');
    if (!builds && !sends) return `- ${name}: no gestionada. No crees ni cambies nada en ella.`;
    const from = record.receivesFrom.map((alias) => (alias === record.propertyAlias ? 'sí misma' : `"${alias}"`)).join(', ');
    if (builds && sends) {
      return `- ${name}: constructor y distribuidor ${describeScope(record)}${from ? `, recibe eventos de ${from}` : ''}. Aquí van los eventos (${builderEventsText(styles)}) y también las plantillas de plataformas (GA4, Meta, Ads y similares) con sus triggers.`;
    }
    if (builds) {
      return `- ${name}: constructor ${describeScope(record)}. Aquí van los eventos: ${builderEventsText(styles)}.`;
    }
    return `- ${name}: distribuidor ${describeScope(record)}${from ? `, recibe eventos de ${from}` : ''}. Aquí van las plantillas de plataformas (GA4, Meta, Ads y similares) y sus triggers; nunca el SDK ni el Custom HTML que arma eventos.`;
  });
  return `\nRoles de las propiedades de esta organización (los eligió el usuario). El rol constructor arma los eventos en el sitio; el rol distribuidor envía los eventos a las plataformas. Al hablarle al usuario llámalos siempre «constructor» y «distribuidor», nunca «tracking», «hub», «receptor» ni «captura»:\n${lines.join('\n')}\nCada evento va en el constructor cuyo alcance cubre la ruta del evento; gana el más específico: rutas, después subdominio, después dominio. Los tags de plataforma de ese evento van en las propiedades distribuidoras que reciben de ese constructor (puede ser la misma propiedad, si tiene los dos roles). El estilo del evento (sdk o native) se elige según los estilos que admite ese constructor. Un evento native va completo (trigger y tag de la plataforma) en una sola propiedad: la distribuidora que recibe de ese constructor, o el mismo constructor si también es distribuidor o si ninguna propiedad distribuidora recibe de él. Para el QA usa una URL dentro del alcance del contenedor donde creaste el tag. Usa estas reglas salvo que el usuario pida explícitamente otra propiedad.\n`;
}

/** Pregunta del dominio en el primer turno, salvo que el primer mensaje ya traiga una URL. */
function buildFirstTurnLine(
  active: Array<{ baseUrl?: string | null }>,
  isFirstTurn: boolean | undefined,
  firstUserMessageText: string | undefined
): string {
  // Pedido explícito: al iniciar una conversación nueva, el chat confirma el
  // dominio ANTES de hacer cualquier otra cosa — nunca lo asume en silencio
  // aunque ya esté guardado. Solo tiene sentido una vez por conversación
  // (isFirstTurn), y solo si hay algún dominio guardado para confirmar —
  // si ninguna propiedad activa tiene uno, no hay nada que confirmar acá
  // (sigue haciendo falta preguntarlo la primera vez que haga falta un
  // baseUrl, como ya indica la regla de abajo).
  //
  // Hallazgo real (2026-09-15, reportado por el usuario): con esta línea
  // incondicional, el chat volvía a preguntar el dominio aunque el usuario
  // ya lo hubiera escrito explícito en ese mismo primer mensaje (hoy: la URL
  // literal dentro de la prosa del formulario, ej.
  // "https://visa-magdalena.lovable.app/") — redundante, y contradice la
  // regla de arriba ("Lo que dice el usuario... es un DATO") en la práctica:
  // el dato estaba ahí, el chat lo ignoraba y preguntaba igual. Fix: si el
  // primer mensaje ya trae una URL completa (http/https), no hace falta
  // confirmarla — ya está dada, no guardada en silencio. Sigue preguntando
  // cuando el usuario NO menciona ninguna URL, que es el caso que motivó el
  // pedido original.
  const firstMessageAlreadyHasUrl = firstUserMessageText ? /https?:\/\//i.test(firstUserMessageText) : false;
  const firstTurnLine =
    isFirstTurn && active.some((a) => a.baseUrl) && !firstMessageAlreadyHasUrl
      ? '\nEste es tu primer mensaje en esta conversación: antes de cualquier otra cosa, pregúntale al usuario si vas a trabajar sobre el/los dominio(s) listados arriba, o si prefiere darte uno distinto. Espera su confirmación antes de llamar ninguna tool.\n'
      : '';
  return firstTurnLine;
}

/**
 * Gap real: `restrictToolsToAccessibleProperties()` YA calcula `accessible`
 * (la lista de propiedades del usuario) para armar el filtro de RBAC, pero
 * hasta este fix nunca se la contaba al modelo — el chat no recibe ninguna
 * señal de qué propiedad está "activa", así que no tenía forma de saber qué
 * aliases existen ni motivo para preguntar cuál usar cuando hay más de uno.
 *
 * `activePropertyAliases` son las propiedades que el usuario marcó
 * explícitamente en el selector obligatorio del Chat
 * (`ui/components/chat-property-selector.tsx`, mandadas por
 * `ui/components/chat-panel.tsx`) — nunca inferidas ni "la primera de la
 * lista". El bloque que arma esto abajo es solo INFORMATIVO — la protección
 * real es el gate técnico de `restrictToolsToAccessibleProperties()`, que
 * intersecta `activePropertyAliases` con el RBAC real y rechaza cualquier
 * tool call fuera de ese set, sin importar qué diga este prompt.
 *
 * Con 0 propiedades accesibles, o sin ninguna elegida, devuelve el prompt
 * estático sin cambios.
 */
const TAGGING_STYLE_LABEL: Record<TaggingStyle, string> = {
  sdk: 'sdk (al usuario: «SDK de GTM Tracking Agent»; SDK + Custom HTML)',
  native: 'native (al usuario: «Nativo de GTM»; tag de la plataforma con un trigger de GTM)',
};

/**
 * Estilos de etiquetado por propiedad activa (ver gtm/tagging-style.ts) y la
 * regla para elegir el de cada evento. La guía del estilo nativo solo se suma
 * si alguna propiedad lo admite: el prompt base ya describe el estilo sdk.
 */
export function buildTaggingStyleLine(active: Array<{ propertyAlias: string; taggingStyles?: TaggingStyle[] | null }>): string {
  const perProperty = active.map((a) => ({ alias: a.propertyAlias, styles: taggingStylesOf(a) }));
  if (perProperty.every((p) => p.styles.length === 1 && p.styles[0] === 'sdk')) return '';
  const lines = perProperty
    .map((p) => `- ${p.alias}: ${p.styles.map((style) => TAGGING_STYLE_LABEL[style]).join(' y ')}`)
    .join('\n');
  const usesNative = perProperty.some((p) => p.styles.includes('native'));
  return `
Estilo de etiquetado de cada propiedad (se elige por evento):
${lines}
- Si la propiedad admite un solo estilo, construye el evento con ese estilo, sin preguntar.
- Si admite los dos, antes de construir llama a gtm_detect_tagging_style y sigue cómo están hechos los eventos parecidos del contenedor (misma plataforma, mismo tipo de interacción). Si no hay ninguno parecido, pregúntale una sola vez en lenguaje simple, por ejemplo: "¿Prefieres que este evento use el SDK de GTM Tracking Agent o el tag de la plataforma directo en GTM (estilo Nativo de GTM)?". No vuelvas a preguntarlo en la misma conversación.
- Un mismo contenedor puede tener eventos de los dos estilos: el estilo de este evento no cambia los demás.
- El SDK de tracking solo se instala en un constructor confirmado que admite sdk; en una propiedad solo native no llames a gtm_ensure_tracking_sdk_installed.
${usesNative ? `\n${NATIVE_TAGGING_GUIDE}\n` : ''}`;
}

export function buildSystemPrompt(
  accessible: Array<{
    propertyAlias: string;
    role: PropertyRole;
    baseUrl?: string | null;
    description?: string | null;
    taggingStyles?: TaggingStyle[] | null;
  }>,
  activePropertyAliases?: string[],
  containerRoles?: ContainerRoleRecord[],
  // `true` cuando este es el primer mensaje del usuario en la conversación
  // (todavía no respondió el asistente) — pedido explícito: "al iniciar el
  // chat debe preguntar si trabajará sobre el dominio configurado... o
  // otro". Solo tiene sentido preguntarlo UNA vez, al arrancar — no en cada
  // turno posterior de la misma charla.
  isFirstTurn?: boolean,
  // "Knowledge" (pedido explícito) — vocabulario GLOBAL de la organización,
  // independiente de las propiedades activas: se inyecta aunque `active`
  // termine vacío no tendría sentido (el prompt entero corta antes, ver
  // abajo), pero a diferencia de `placementLine` no depende de qué
  // propiedades estén elegidas, es el mismo bloque siempre que exista.
  knowledge?: Knowledge,
  // Id del evento de Knowledge elegido en el formulario guiado (pedido
  // explícito 2026-09-15) — viaja como dato estructurado (`metadata` del
  // mensaje, ver `ai/routes.ts`), nunca se infiere parseando texto. Cuando
  // está presente, `knowledgeEventLines` se acota a ESE evento nada más.
  selectedEventId?: string,
  // Texto del primer mensaje del usuario en esta conversación — solo para
  // decidir si hace falta preguntar el dominio en `firstTurnLine` (ver abajo,
  // hallazgo real 2026-09-15): si el usuario ya escribió una URL completa en
  // ese mismo mensaje (la URL literal dentro de la prosa del formulario), el
  // chat no tiene que
  // preguntar de nuevo. Nunca se usa para nada más — el resto del prompt
  // sigue sin parsear el mensaje del usuario.
  firstUserMessageText?: string
): string {
  if (accessible.length === 0) return CHAT_SYSTEM_PROMPT;
  const active = accessible.filter((a) => activePropertyAliases?.includes(a.propertyAlias));

  if (active.length === 0) return CHAT_SYSTEM_PROMPT;

  // El dominio es el valor por DEFECTO de `baseUrl` para las tools de
  // navegador de esta propiedad — nunca una restricción exclusiva: un
  // contenedor puede servir más de un dominio (staging, subdominios), así
  // que el usuario sigue pudiendo pisarlo con una URL distinta en su
  // mensaje para una tarea puntual. Ausente en propiedades conectadas antes
  // de este campo — ahí sigue haciendo falta preguntarlo. `description`
  // (Knowledge) es lo que le dice al modelo CÓMO aplicar el vocabulario
  // global de eventos/parámetros a esta propiedad en particular.
  const activeList = active
    .map(
      (a) =>
        `- ${a.propertyAlias} (tu rol: ${a.role}${a.baseUrl ? `, dominio: ${a.baseUrl}` : ''}${a.description ? `, sobre esta propiedad: ${a.description}` : ''})`

    )
    .join('\n');

  const knowledgeLine = buildKnowledgeLine(knowledge, isFirstTurn, selectedEventId);

  const taggingStyleLine = buildTaggingStyleLine(active);

  const placementLine = buildPlacementLine(containerRoles, activePropertyAliases, active);

  const firstTurnLine = buildFirstTurnLine(active, isFirstTurn, firstUserMessageText);

  // Pedido explícito 2026-09-15: "cada chat es un evento, no se hace
  // varios". Regla de alcance de la conversación — independiente de si el
  // catálogo de Knowledge se mandó completo o acotado (ver
  // `knowledgeEventLines` arriba), aplica en TODOS los turnos, no solo el
  // primero.
  const oneEventPerChatLine = `\nEsta conversación construye un solo evento de tracking: sigue refinándolo en turnos posteriores si hace falta (agregar parámetros, ajustar el trigger, corregir el selector, mejorar la configuración), incluso después de darlo por terminado. Si el usuario pide trackear algo distinto de lo que ya se armó en este chat, dile que abra una conversación nueva para eso. Nunca crees un segundo evento dentro de este mismo hilo.\n`;

  return `${CHAT_SYSTEM_PROMPT}

Estás trabajando en esta conversación sobre estas propiedades (elegidas explícitamente por el usuario en el selector del Chat):
${activeList}
${knowledgeLine}${taggingStyleLine}${placementLine}${firstTurnLine}${oneEventPerChatLine}
No toques ninguna otra propiedad sin que el usuario lo pida explícitamente. Y aunque lo pida, esa propiedad tiene que estar entre las que ves aquí arriba; si no lo está, avísale que la marque en el selector antes de continuar.
El nombre de la propiedad ("Sitio de prueba", "Tienda principal"...) se pasa en propertyAlias EXACTAMENTE como aparece en la lista de arriba, con sus mayúsculas y espacios. Nunca lo conviertas a slug, minúsculas o kebab-case ("sitio-de-prueba" NO es el alias de "Sitio de prueba"): el alias se compara literal, y uno que no coincide se rechaza como si no tuvieras permiso sobre esa propiedad (hallazgo real: el modelo recibía "no tienes permiso de editor+" y lo reportaba como una falla de conexión con Google Tag Manager, que no tiene nada que ver).
Cuando una tool pida baseUrl, usa el dominio de la propiedad listado arriba por defecto, sin preguntarlo. Solo pide o usa una URL distinta si el usuario la menciona explícitamente para esa tarea (ej. una página puntual, un ambiente de staging), o si la propiedad no tiene ningún dominio listado.`;
}
