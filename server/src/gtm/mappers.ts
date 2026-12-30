/**
 * Traduce la intención del modelo de IA (parámetros de las herramientas
 * MCP, ver API.md) a los payloads exactos que espera la API de GTM para
 * tags, triggers y variables, y de vuelta a nuestros tipos de dominio.
 */
import type { tagmanager_v2 } from 'googleapis';
import { nativeTriggerFields } from './native-triggers.js';
import type {
  ConflictEntity,
  EntityType,
  Tag,
  TagConfig,
  Trigger,
  TriggerConfig,
  Variable,
  VariableConfig,
} from './types.js';

/**
 * GTM inyecta el HTML de un tag `html` como *markup*: solo se ejecutan los elementos `<script>` que
 * contenga. El JavaScript sin envoltorio queda como un NODO DE TEXTO en el `<body>` y nunca corre.
 *
 * Por eso el valor de `html` se normaliza aquí, el único punto por el que pasan todos los payloads de
 * tag. Es una normalización de FORMATO: el JS no se toca, solo se envuelve.
 *
 * Aplica a todo `html` no vacío y no puede romper un tag que funcione: el validador
 * (`security/validator.ts`, aplicado en `gtm_create_tag` y `gtm_update_tag`) trata un html sin `<script>`
 * como JS y rechaza el markup que no sea JS válido. Lo que llega aquí es JS, que se ejecuta igual una vez
 * envuelto, o markup con su propio `<script>`, que pasa intacto.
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
 * solo se pierde si alguien borra el comentario.
 */
export const TRACKING_SDK_INSTALL_MARKER = 'SDK de Tracking';

/**
 * Detecta un tag de EVENTO (el que le pasa su `EventConfig` al SDK compartido)
 * por su html: contiene `window.tracker` y no es el tag de instalación del SDK
 * (ver `TRACKING_SDK_INSTALL_MARKER`).
 */
export function isEventTagHtml(html: string | null | undefined): boolean {
  return (
    typeof html === 'string' &&
    /window\.tracker|\bregisterEvent\s*\(/.test(html) &&
    !html.includes(TRACKING_SDK_INSTALL_MARKER)
  );
}

/**
 * El tag de evento NO necesita guardia de registro diferido: el tag del SDK instala en Init el buzón de
 * arranque (`window.trackerQueue` y los tres métodos que encolan, ver sdk/README.md), e Init siempre
 * dispara antes que Page View. Cuando corre el tag de evento, el buzón ya existe y `registerEvent` encola
 * la llamada. La garantía es el orden de los triggers, no una espera.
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
 * `customEventFilter` simplificado: solo el caso más común (comparar el
 * nombre del evento con `equalsValue`). Filtros más elaborados se agregan
 * cuando un caso de uso real los necesite.
 */
/**
 * `customEventFilter` llega en la forma simplificada (pares variable/valor) y
 * se traduce a `Condition`; los campos de los triggers nativos (tipo
 * normalizado, `autoEventFilter`, espera de tags, Timer, Element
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
 * `Schema$Entity` de la API de GTM es un envoltorio genérico: solo trae uno de `tag`, `trigger` o
 * `variable`. Devuelve `null` si no trae ninguno, porque el tipo de la API no lo garantiza.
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
