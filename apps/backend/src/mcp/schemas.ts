/**
 * Schemas de zod de los parámetros de las herramientas MCP (gtm_* y browser_*).
 */
import { z } from 'zod';
import type { GtmParameter } from '../gtm/types.js';

export const triggerTypeSchema = z.enum(['click', 'view', 'form-submit', 'storage-change', 'network', 'postmessage']);

export const interactionSchema = z.union([
  z.object({ type: z.literal('goto'), url: z.string() }),
  z.object({ type: z.literal('click'), selector: z.string() }),
  z.object({ type: z.literal('fill'), selector: z.string(), value: z.string() }),
  z.object({ type: z.literal('wait'), ms: z.number() }),
]);

/**
 * Plumbing interno — nunca lo llena el modelo de IA. `src/ai/chat.ts`
 * (`restrictToolsToAccessibleProperties`) resuelve la credencial real de la
 * propiedad ANTES de ejecutar cada tool call y SOBRESCRIBE este campo
 * siempre, sin importar qué haya mandado el modelo — mismo principio que
 * `approvalRecordId` (nunca confiar en un valor de seguridad que venga de
 * la tool call). Ver API.md, sección "Campo `credential`".
 */
export const credentialSchema = z
  .discriminatedUnion('source', [
    z.object({ source: z.literal('service_account') }),
    z.object({ source: z.literal('oauth'), accessToken: z.string(), accountId: z.string() }),
    z.object({ source: z.literal('stape'), userId: z.string() }),
  ])
  .optional();

export const containerQaConfigSchema = z.object({ authorizationCode: z.string(), environmentId: z.string() });

export const qaSuiteItemSchema = z.object({
  itemId: z.string(),
  taggingStyle: z.enum(['sdk', 'native']).optional(),
  interactions: z.array(interactionSchema),
  expectedEvent: z.string(),
  // Opcional: con el EventConfig presente, el matcher del dataLayer sale del
  // propio SDK (tipo genérico + event_name de su `name`) en vez de comparar
  // `expectedEvent` crudo contra `entry.event` — ver buildDataLayerMatcher
  // (browser/datalayer.ts) y ARCHITECTURE.md 7.4.
  eventConfig: z.record(z.string(), z.unknown()).optional(),
});

/**
 * `EventConfig` es opaco acá a propósito — se pasa tal cual a
 * `window.tracker.registerEvent(eventConfig)` dentro de la página, el
 * schema completo vive en `sdk/README.md` (fuente de verdad del motor), no
 * se duplica en Zod. Solo se exige lo mínimo para descartar un objeto
 * vacío/inválido antes de gastar una sesión de Playwright.
 */
export const eventConfigSchema = z.object({ id: z.string(), name: z.string(), trigger: z.string() }).passthrough();

export const qaSpecSchema = z.object({
  baseUrl: z.string(),
  taggingStyle: z
    .enum(['sdk', 'native'])
    .optional()
    .describe(
      "Estilo del evento. 'native': la etiqueta de la plataforma disparada por un activador de GTM; no hay push del SDK, así que el QA se valida por el hit de red (platformExpectations con event, o networkMatchAll) y no lleva eventConfig. Si se omite: el único estilo de la propiedad, o 'sdk' si admite los dos."
    ),
  interactions: z.array(interactionSchema),
  expectedEvent: z.string(),
  // QA manual real (ARCHITECTURE.md 7.7/7.8) — mismo EventConfig que el
  // chat le pasó a browser_preview_event_config para este tag, se guarda
  // para armar el link del botón "Abrir QA manual" (frontend
  // manual-qa-link.ts). Opcional: items registrados antes de este campo no
  // lo tienen.
  eventConfig: eventConfigSchema.optional(),
  // Validación por RED (modo smoke): `networkMatch` pide que aparezca ALGUNO de
  // los fragmentos (URL o cuerpo del request); `networkMatchAll` pide TODOS. Se
  // usa para bases (que no emiten evento al dataLayer) y para probar que un tag
  // de plataforma disparó con su evento y sus parámetros: GA4 manda
  // `en=<evento>` + `ep.<param>=...` en el cuerpo del POST, así que exigir
  // `en=...` + cada `ep.*` es lo que distingue "el tag disparó" de "la base
  // mandó un page_view" (o de un cambio que rompió los parámetros).
  networkMatch: z.array(z.string()).optional(),
  networkMatchAll: z.array(z.string()).optional(),
  expectHits: z
    .number()
    .int()
    .min(1)
    .optional()
    .describe(
      'Cuántos hits/eventos se esperan (por defecto, al menos uno). Sirve para detectar duplicados: un tag que dispara dos veces es un bug tan real como uno que no dispara.'
    ),
  runs: z
    .number()
    .int()
    .min(1)
    .optional()
    .describe(
      'Cuántas veces corre el item (default 1). Con más de una, TODAS las corridas tienen que dar el mismo resultado: un QA de navegador intermitente no sirve como veredicto.'
    ),
  validatePayload: z
    .boolean()
    .optional()
    .describe(
      'Valida la forma del evento contra el EventConfig: nombre en snake_case igual al configurado y cada parámetro declarado presente y con valor (las claves extra se avisan, no fallan).'
    ),
  // Validación por HITS NORMALIZADOS: la forma preferida cuando el item tiene que
  // probar que un tag de plataforma disparó. En vez de fragmentos escritos a mano
  // (que dependen de cómo cada vendor arma su request), el item declara la
  // plataforma y el evento esperado, y el runner lo compara contra los hits que
  // normalizó la capa de detección (URL + cuerpo + hooks de JS). `params` exige
  // que cada parámetro declarado llegue con ese valor.
  platformExpectations: z
    .array(
      z.object({
        platform: z.string().describe('Plataforma destino: ga4, meta, tiktok, linkedin, bing_uet, google_ads, floodlight, clarity, x_ads.'),
        event: z.string().optional().describe('Nombre del evento esperado en el hit (ej. `button_click_hero`).'),
        accountId: z.string().optional().describe('ID de la cuenta/pixel/tag esperado en el hit (ej. `G-XXXX`, `513568524516621`).'),
        params: z.record(z.string()).optional().describe('Parámetros que el hit tiene que traer con ese valor.'),
      })
    )
    .optional(),
});

export const entityTypeSchema = z.enum(['tag', 'trigger', 'variable']);

export const entityRefSchema = z.object({
  entityType: entityTypeSchema,
  entityId: z.string(),
  entityName: z.string(),
});

/**
 * Parámetro de GTM. Es recursivo a propósito: `type: 'list'` usa `list` (una
 * lista de parámetros, sin `key`) y `type: 'map'` usa `map` (parámetros con
 * `key` única) — shapes documentados por la propia API
 * (`Schema$Parameter`, googleapis/.../tagmanager/v2.d.ts). Sin esto no se
 * puede armar `eventParameters` de un tag de GA4 (`gaawe`) ni los campos de
 * una plantilla de terceros (Meta/TikTok/Bing/Clarity).
 *
 * Exportado para el test del schema (`tests/gtm.mcp-schemas.test.ts`).
 */
export const gtmParameterSchema: z.ZodType<GtmParameter> = z.lazy(() =>
  z.object({
    type: z.string(),
    key: z.string(),
    value: z.string().optional(),
    list: z.array(gtmParameterSchema).optional(),
    map: z.array(gtmParameterSchema).optional(),
  })
);

export const tagConfigSchema = z.object({
  name: z.string(),
  type: z
    .string()
    .describe(
      "Type del tag. Para plataformas nativas es el type real: 'gaawe' (GA4), 'googtag' (base Google Tag), 'awct'/'sp' (Ads) y 'flc'/'fls' (Floodlight), 'baut' (Bing), 'html' (Custom HTML). Para un tag creado con una **plantilla de galería** (Meta, TikTok, Clarity, LinkedIn) manda el sentinel 'gallery' junto con `platform`: el type real es `cvt_<galleryTemplateId>`, un id que solo conoce GTM, y el backend lo resuelve contra la plantilla oficial instalada (la instala si falta, con la integración ya registrada). Nunca inventes un `cvt_...`."
    ),
  platform: z
    .string()
    .optional()
    .describe(
      'Id de la plataforma de destino del catálogo (ga4, google_ads, floodlight, meta, tiktok, bing, clarity, linkedin, custom). Obligatorio cuando `type` es el sentinel "gallery": de ahí sale qué plantilla oficial define el type real. En plataformas nativas se ignora.'
    ),
  tagRole: z
    .enum(['base', 'event'])
    .optional()
    .describe(
      "Solo para plataformas de galería que usan plantillas DISTINTAS para la base y para los eventos (hoy TikTok): 'base' si el tag es la base de la plataforma, 'event' si es un evento. En TikTok la base es la plantilla de luratic y los eventos la oficial de tiktok. Si no se manda en ese caso, el backend falla cerrado en vez de elegir una."
    ),
  parameter: z.array(gtmParameterSchema).optional(),
  firingTriggerId: z
    .array(z.string())
    .optional()
    .describe(
      "Ids de los triggers que disparan el tag. Para un tag de evento (el que llama a window.tracker.registerEvent) usa 'Page View' (probado en vivo), 'Dom Ready' o un trigger de interacción (Click, Custom Event, Form Submit). NUNCA 'Initialization - All Pages': ese es el trigger del tag del SDK (el que deja disponible window.tracker.registerEvent) y el tag puede dispararse antes que él y reventar con \"Cannot read properties of undefined (reading 'registerEvent')\". Si mandas un trigger de Init, el backend lo reemplaza por 'Page View - All Pages' igual."
    ),
  paused: z.boolean().optional(),
});

const triggerConditionSchema = z.object({ type: z.string(), parameter: z.array(gtmParameterSchema) });

export const triggerConfigSchema = z.object({
  name: z.string(),
  type: z
    .string()
    .describe(
      "Tipo real del trigger en GTM. Estilo sdk: 'INIT' (Initialization - All Pages, sólo para el tag del SDK), 'PAGEVIEW' (Page View - All Pages, el que usan los tags de evento por defecto), 'DOMREADY', 'WINDOWLOADED', 'CUSTOM_EVENT'. Activadores nativos (estilo native): 'click' (todos los elementos), 'linkClick' (solo enlaces), 'formSubmission', 'elementVisibility', 'scrollDepth', 'historyChange', 'timer'; también se aceptan como los escribe una exportación (LINK_CLICK, FORM_SUBMISSION…)."
    ),
  // Forma simplificada (ver docs/API.md): la herramienta ya envuelve
  // `variable` en {{ }}. Por eso `variable` es el NOMBRE pelado de la
  // variable, sin llaves — y para un Custom Event el primer filtro siempre
  // usa la built-in `_event` (no se crea ni se busca, GTM la provee).
  customEventFilter: z
    .array(
      z.object({
        variable: z
          .string()
          .describe(
            "Nombre de la variable SIN llaves. Ejemplos: '_event' (built-in que GTM ya provee, no se crea ni se busca — va SIEMPRE en el primer filtro de un Custom Event) o 'DataLayer - event_name'."
          ),
        equalsValue: z.string().describe("Valor literal a comparar. Ej.: 'custom.track' o 'ecommerce.track'."),
      })
    )
    .optional()
    .describe(
      "Condición del trigger como pares variable/valor, en AND. Custom Event: [{variable:'_event', equalsValue:'custom.track'}]. Para un evento puntual, agrega [{variable:'DataLayer - event_name', equalsValue:'<name del EventConfig en snake_case>'}]."
    ),
  filter: z
    .array(triggerConditionSchema)
    .optional()
    .describe(
      "Condiciones de disparo («se activa en: algunos…»). Para un clic sobre un elemento: [{type:'cssSelector', parameter:[{type:'template',key:'arg0',value:'{{Click Element}}'},{type:'template',key:'arg1',value:'<selector CSS>'}]}]. Para una ruta: arg0 '{{Page Path}}'. Las variables integradas que uses acá se habilitan solas."
    ),
  autoEventFilter: z
    .array(triggerConditionSchema)
    .optional()
    .describe(
      "Solo linkClick, formSubmission y timer: «habilitar este activador cuando…» (normalmente la página, con arg0 '{{Page URL}}'). Si se omite y hace falta, se usa todas las páginas."
    ),
  waitForTags: z.boolean().optional().describe('Solo linkClick y formSubmission: esperar a que disparen las etiquetas antes de seguir el enlace o enviar el formulario.'),
  waitForTagsTimeoutMs: z.number().int().optional().describe('Tiempo máximo de esa espera, en milisegundos (100 a 10000; GTM usa 2000).'),
  checkValidation: z.boolean().optional().describe('Solo linkClick y formSubmission: disparar solo si otro código de la página no canceló la acción.'),
  timer: z
    .object({
      intervalMs: z.number().int(),
      limit: z.number().int(),
      eventName: z.string().optional(),
    })
    .optional()
    .describe("Obligatorio para type 'timer': intervalo en milisegundos, cuántas veces como máximo y nombre del evento (por defecto gtm.timer)."),
  elementVisibility: z
    .object({
      selectorType: z.enum(['css', 'id']),
      selector: z.string(),
      firingFrequency: z.enum(['once', 'oncePerElement', 'manyPerElement']).optional(),
      minPercentVisible: z.number().int().optional(),
      observeDomChanges: z.boolean().optional(),
    })
    .optional()
    .describe("Obligatorio para type 'elementVisibility': selector CSS o id del elemento (sin '#'), frecuencia y porcentaje visible mínimo (por defecto 50)."),
  scrollDepth: z
    .object({ verticalPercentages: z.array(z.number().int()) })
    .optional()
    .describe("Obligatorio para type 'scrollDepth': porcentajes verticales, por ejemplo [25, 50, 75, 90]."),
});

/**
 * Config de una variable (ver `gtm_create_variable`). El caso central es la
 * Data Layer Variable: `type: 'v'` con `parameter: [{key: 'name', value:
 * 'event_data.section'}, {key: 'dataLayerVersion', value: '2'}]`, que después
 * se referencia en un tag como `{{DataLayer - section}}`.
 */
export const variableConfigSchema = z.object({
  name: z.string(),
  type: z
    .string()
    .describe("Tipo real de la variable en GTM. El que usa este flujo: 'v' (Data Layer Variable)."),
  parameter: z
    .array(gtmParameterSchema)
    .optional()
    .describe(
      "Parámetros de la variable. Data Layer Variable: [{type:'template', key:'name', value:'event_data.<parámetro>'}, {type:'integer', key:'dataLayerVersion', value:'2'}]."
    ),
});
