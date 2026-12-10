/**
 * Traduce la intención del modelo de IA (parámetros de las herramientas
 * MCP, ver API.md) a los payloads exactos que espera la API de GTM para
 * tags, triggers y variables, y de vuelta a nuestros tipos de dominio.
 */
import type { tagmanager_v2 } from 'googleapis';
import { nativeTriggerFields } from './native-triggers.js';
import type { ConflictEntity, EntityType, Tag, TagConfig, Trigger, TriggerConfig, Variable, VariableConfig } from './types.js';

/**
 * GTM inyecta el HTML de un tag `html` como *markup*: sólo los elementos
 * `<script>` que contenga llegan a ejecutarse; el JavaScript pelado (sin
 * envoltorio) queda como NODO DE TEXTO inerte en el `<body>` y nunca corre.
 *
 * Hallazgo real 2026-09-16 ("Sitio de prueba", GTM-PRUEBA01, evidencia en vivo
 * sobre la versión QA): el tag 19 guardaba
 * `(function(){ window.tracker.registerEvent({...}); })()` — sin envoltorio —
 * así que el `registerEvent` nunca se ejecutaba (`window.tracker._events`
 * vacío, el dataLayer sólo con `gtm.js`/`gtm.dom`/`gtm.load`/`tracker.ready`,
 * el QA en timeout). Se descartó con evidencia que fuera el parámetro
 * `supportDocumentWrite` o un iframe sandbox: el texto del tag aparecía como
 * nodo de texto hijo directo de `BODY`, y el MISMO JS envuelto en `<script>`
 * sí ejecuta.
 *
 * Por eso el valor de `html` se normaliza acá, en el único punto por el que
 * pasan todos los payloads de tag: es una normalización de FORMATO que GTM
 * exige, nunca de contenido (el JS no se toca, sólo se lo envuelve).
 *
 * Aplica a TODO parámetro `html` no vacío, no sólo a los tags de evento, y no
 * puede romper un tag que antes funcionara: el validador
 * (`security/validator.ts`, enforced en `gtm_create_tag`/`gtm_update_tag`)
 * trata un html sin `<script>` como JS y rechaza cualquier markup que no sea
 * JS válido — así que lo único que llega acá es JS (que ejecuta igual una vez
 * envuelto) o markup con su propio `<script>`, que pasa intacto.
 */
export function ensureScriptWrappedHtml(html: string): string {
  if (html.trim() === '' || /<script[\s>]/i.test(html)) return html;
  return `<script>\n${html}\n</script>`;
}

/**
 * Marca del tag de instalación del SDK compartido — va en la primera línea de
 * su html (un comentario HTML generado por `tracking-sdk-install.ts`).
 *
 * Es la ÚNICA forma de distinguirlo de un tag de EVENTO: desde que el tag del
 * SDK lleva adentro el buzón de arranque (`window.trackerQueue` +
 * `window.tracker`, ver sdk/README.md), su html también contiene
 * `window.tracker` — sin esta marca se lo trataría como tag de evento (se le
 * reescribiría el trigger de Init por el de DOM Ready, y podría terminar
 * corriendo DESPUÉS de los tags que dependen de él).
 *
 * Sobrevive a un rename hecho a mano en GTM (renombrar no toca el contenido);
 * sólo se pierde si alguien borra el comentario.
 */
export const TRACKING_SDK_INSTALL_MARKER = 'SDK de Tracking';

/**
 * Detecta un tag de EVENTO (el que le pasa su `EventConfig` al SDK compartido)
 * por su html: contiene `window.tracker` y no es el tag de instalación del SDK
 * (ver `TRACKING_SDK_INSTALL_MARKER`).
 */
export function isEventTagHtml(html: string | null | undefined): boolean {
  return typeof html === 'string' && html.includes('window.tracker') && !html.includes(TRACKING_SDK_INSTALL_MARKER);
}

/**
 * El tag de evento NO necesita guardia de registro diferido: el tag del SDK
 * instala el buzón de arranque (`window.trackerQueue` + los tres métodos que
 * encolan, ver sdk/README.md) en el trigger de Init, y los tags de evento van
 * en DOM Ready — Init siempre dispara antes que DOM Ready, así que cuando
 * corre el tag de evento el buzón ya existe y `registerEvent` encola la
 * llamada en vez de reventar con `TypeError`. La garantía es el orden de los
 * triggers (dato estructural de GTM), no una espera.
 *
 * Historial: hasta 2026-09-17 este html se envolvía en
 * `__agentRegisterWhenReady` (reintentos cada 100 ms hasta 10 s) porque el SDK
 * se cargaba con un `<script src>` asíncrono y nada garantizaba el orden
 * (medido en vivo entonces: `gtm.js` → `gtm.dom` → `gtm.load` →
 * `tracker.ready`, no determinista). El buzón del tag del SDK reemplazó esa
 * guardia, así que el tag de evento queda con el EventConfig tal cual lo
 * escribió el modelo.
 */

function normalizeTagHtmlValue(html: string): string {
  return ensureScriptWrappedHtml(html);
}

function normalizeTagHtmlParameters(
  parameter: tagmanager_v2.Schema$Parameter[] | undefined
): tagmanager_v2.Schema$Parameter[] | undefined {
  // Solo el `html` de nivel superior: los parámetros anidados (`list`/`map`,
  // ej. `eventParameters` de un tag de GA4) son datos de configuración, no el
  // markup que GTM inyecta en la página — envolverlos en `<script>` sería un
  // cambio de contenido, no de formato.
  return parameter?.map((item) =>
    item.key === 'html' && typeof item.value === 'string' && item.value.trim() !== ''
      ? { ...item, value: normalizeTagHtmlValue(item.value) }
      : item
  );
}

export function tagConfigToPayload(config: TagConfig): tagmanager_v2.Schema$Tag {
  return {
    name: config.name,
    type: config.type,
    parameter: normalizeTagHtmlParameters(config.parameter),
    firingTriggerId: config.firingTriggerId,
    paused: config.paused,
  };
}

export function mergeTagPatch(current: tagmanager_v2.Schema$Tag, patch: Partial<TagConfig>): tagmanager_v2.Schema$Tag {
  return {
    ...current,
    ...(patch.name !== undefined ? { name: patch.name } : {}),
    ...(patch.type !== undefined ? { type: patch.type } : {}),
    ...(patch.parameter !== undefined ? { parameter: normalizeTagHtmlParameters(patch.parameter) } : {}),
    ...(patch.firingTriggerId !== undefined ? { firingTriggerId: patch.firingTriggerId } : {}),
    ...(patch.paused !== undefined ? { paused: patch.paused } : {}),
  };
}

/**
 * Payload de una variable de GTM: passthrough del shape de la API (incluidos
 * `list`/`map` anidados). A diferencia de los tags no hay nada que normalizar
 * acá — la normalización de `html` es exclusiva del markup de un tag.
 */
export function variableConfigToPayload(config: VariableConfig): tagmanager_v2.Schema$Variable {
  return {
    name: config.name,
    type: config.type,
    parameter: config.parameter,
  };
}

/**
 * `customEventFilter` simplificado: sólo el caso más común (comparar el
 * nombre del evento con `equalsValue`). Filtros más elaborados se agregan
 * cuando un caso de uso real los necesite.
 */
/**
 * `customEventFilter` llega en la forma simplificada (pares variable/valor) y
 * se traduce a `Condition`; los campos de los activadores nativos (tipo
 * normalizado, `autoEventFilter`, espera de etiquetas, Timer, Element
 * Visibility, Scroll Depth) salen de `nativeTriggerFields`
 * (gtm/native-triggers.ts). Solo incluye lo que la config trae, así sirve
 * también para el parche de `gtm_update_trigger`.
 */
export function triggerConfigToPayload(config: Partial<TriggerConfig>): tagmanager_v2.Schema$Trigger {
  return {
    ...(config.name !== undefined ? { name: config.name } : {}),
    ...(config.type !== undefined ? { type: config.type } : {}),
    ...(config.customEventFilter !== undefined
      ? {
          customEventFilter: config.customEventFilter.map((f) => ({
            type: 'equals',
            parameter: [
              { type: 'template', key: 'arg0', value: `{{${f.variable}}}` },
              { type: 'template', key: 'arg1', value: f.equalsValue },
            ],
          })),
        }
      : {}),
    ...(config.filter !== undefined ? { filter: config.filter } : {}),
    ...nativeTriggerFields(config),
  };
}

export function gtmTagToEntity(tag: tagmanager_v2.Schema$Tag): Tag {
  return { entityType: 'tag', entityId: tag.tagId ?? '', name: tag.name ?? '', raw: tag };
}

export function gtmTriggerToEntity(trigger: tagmanager_v2.Schema$Trigger): Trigger {
  return { entityType: 'trigger', entityId: trigger.triggerId ?? '', name: trigger.name ?? '', raw: trigger };
}

export function gtmVariableToEntity(variable: tagmanager_v2.Schema$Variable): Variable {
  return { entityType: 'variable', entityId: variable.variableId ?? '', name: variable.name ?? '', raw: variable };
}

/**
 * `Schema$Entity` de la API de GTM es un wrapper genérico (ver
 * ARCHITECTURE.md sección 9): solo uno de `tag`/`trigger`/`variable` viene
 * poblado según qué representa. `null` si no viene ninguno (no debería
 * pasar en la práctica, pero la API no lo garantiza en el tipo).
 */
export function gtmMergeEntityToConflictRef(entity: tagmanager_v2.Schema$Entity | undefined): ConflictEntity | null {
  if (!entity) return null;
  if (entity.tag)
    return { entityType: 'tag' as EntityType, entityId: entity.tag.tagId ?? '', entityName: entity.tag.name ?? '' };
  if (entity.trigger) {
    return {
      entityType: 'trigger' as EntityType,
      entityId: entity.trigger.triggerId ?? '',
      entityName: entity.trigger.name ?? '',
    };
  }
  if (entity.variable) {
    return {
      entityType: 'variable' as EntityType,
      entityId: entity.variable.variableId ?? '',
      entityName: entity.variable.name ?? '',
    };
  }
  return null;
}
