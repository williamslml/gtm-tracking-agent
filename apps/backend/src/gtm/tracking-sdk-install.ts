/**
 * Instalación del tag único que carga el SDK de tracking compartido
 * (`window.tracker`, ver sdk/README.md) en el contenedor de una propiedad
 * — una sola vez por propiedad, disparado por el trigger "Initialization -
 * All Pages" (`type: 'INIT'`) — dispara ANTES que los triggers de Page View
 * normales, así `window.tracker` ya está cargado cuando corre cualquier
 * otro tag que dependa de él.
 *
 * Dos bugs reales corregidos acá (hallazgo en producción, 2026-09-14,
 * verificado contra un export real de GTM de la propiedad afectada — ver
 * `TRIGGER DE REFERENCIA.json` en la raíz del repo):
 * 1. **Case sensitivity**: el código comparaba `trigger.type === 'init'`
 *    (minúsculas), y el `client.createTrigger` para crearlo manda
 *    `type: 'INIT'` (mayúsculas, como el resto de los tipos de trigger del
 *    codebase — `CLICK`, `PAGEVIEW`, `CUSTOM_EVENT`, etc., y lo que muestra
 *    un export de GTM). La comparación en minúsculas nunca matcheaba, ni
 *    siquiera si el trigger ya existía. **Ajuste posterior (2026-09-14,
 *    confirmado en vivo contra "Sitio de prueba", GTM-PRUEBA01):** la API de
 *    GTM no es consistente con el casing entre `create` (acepta/devuelve
 *    `'INIT'`) y un `list` posterior del mismo trigger (devolvió `'init'`,
 *    minúsculas) — la comparación es case-insensitive (`type?.toUpperCase()
 *    === 'INIT'`) para tolerar ambos, en vez de asumir uno solo.
 * 2. **Nunca se creaba**: el código solo buscaba el trigger con
 *    `listTriggers` y fallaba si no lo encontraba — asumía que venía creado
 *    por default en todo container nuevo. En la práctica ningún container
 *    trae un trigger de tipo `INIT` creado de entrada (a diferencia de las
 *    *variables* built-in, que sí vienen pre-creadas vía
 *    `built_in_variables` — los triggers no tienen ese mecanismo). El fix:
 *    si `listTriggers` no devuelve ninguno de tipo `'INIT'`, lo CREAMOS acá
 *    con `client.createTrigger` — es un tipo de trigger normal, creable por
 *    API igual que cualquier otro.
 *
 * Desde 2026-09-17 el tag no es sólo el `<script src>`: el mismo `<script>`
 * lleva primero el **buzón de arranque** (`window.trackerQueue` +
 * `window.tracker` con los tres métodos que encolan, ver sdk/README.md) y
 * recién después inyecta el SDK real con `async`. Por eso su html contiene
 * `window.tracker` igual que un tag de evento, y su primera línea es un
 * comentario HTML con la marca `TRACKING_SDK_INSTALL_MARKER` (mappers.ts):
 * es lo único que lo distingue de un tag de evento para el backend. Con el
 * buzón puesto, los tags de evento quedan con su EventConfig limpio (sin
 * guardia de registro diferido): los tags de Init corren siempre antes que los
 * de Page View, así que el buzón ya existe cuando corren.
 *
 * Se llama desde 2 lugares (ninguno duplica esta lógica):
 * - Proactivamente al conectar una propiedad (onboarding-routes.ts).
 * - Como respaldo desde el chat, vía la tool gtm_ensure_tracking_sdk_installed
 *   (mcp/tools/gtm.tools.ts), antes del primer tag de tracking.
 */
import { APP_NAME } from '../config/app.js';
import { assertSdkUrlAllowed, sdkOriginOf, trackingSdkUrlFor } from './sdk-origin.js';
import { getGtmClientForCredential, getProperty } from './client.js';
import { ensureAgentFolder, recordAgentEntity, stripAgentPrefix, withAgentPrefix } from './attribution.js';
import { mergeTagPatch, tagConfigToPayload } from './mappers.js';
import { TRACKING_SDK_WORKSPACE_NAME } from './api/workspaces.js';
import type { ResolvedGtmCredential } from './credentials.js';
import { AppError } from '../lib/errors.js';
import { childLogger } from '../lib/logger.js';
import { validateCustomHTML } from '../security/validator.js';
import { getSdkRoleBlockReason, type TrackingSdkBlockReason } from './tracking-sdk-hub.js';
import type { WorkspaceDiff } from '../approval/diff.js';

const log = childLogger('gtm.tracking-sdk-install');

/** Nombre reservado del tag de instalación — mismo prefijo `[Agent]` que el resto de las entidades gestionadas por el agente. */
export const TRACKING_SDK_TAG_NAME = withAgentPrefix('SDK de Tracking');
/** Nombre del trigger de disparo, creado si el container no lo tiene todavía (ver comentario de arriba). */
export const TRACKING_SDK_TRIGGER_NAME = 'Initialization - All Pages';
/**
 * Workspace exclusivo del SDK (pedido explícito del usuario, 2026-09-14:
 * "debe publicarse automáticamente nada más, cuando se trate del SDK" — el
 * mensaje "instalado, publícalo desde Aprobación" no debe existir en la
 * práctica). Usado SOLO por `installAndPublishTrackingSdk`
 * (sdk-install-and-publish.ts, conexión proactiva + botón manual "Verificar
 * SDK") — nunca por `gtm_ensure_tracking_sdk_installed` (la tool del chat),
 * que sigue recibiendo el `workspaceId` que el modelo ya está usando, a
 * propósito: el SDK tiene que convivir en ESE mismo workspace para que se
 * revise junto con el primer tag de tracking que lo necesita.
 * Como nada más que el SDK EDITA este workspace, el diff contra la última
 * versión publicada nunca puede tener "otro cambio sin revisar" — el guard
 * `isWorkspaceCleanExceptSdkInstall` sigue corriendo (nunca se saltea, ver
 * SECURITY.md) pero en la práctica siempre pasa; queda como red de
 * seguridad ante algo verdaderamente anómalo, no como el camino esperado.
 * OJO: "exclusivo" es sobre quién lo EDITA, no sobre su contenido inicial —
 * un workspace nuevo de GTM no arranca vacío, es una copia de todo lo que ya
 * esté publicado en el contenedor (otros tags/triggers preexistentes, ajenos
 * al SDK, aparecen igual en `listTags`/`listTriggers` acá). Confundir esto
 * causó un bug real (2026-09-14, ver el comentario largo en
 * `ensureTrackingSdkInstalled`) — nunca asumir en este workspace que "lo
 * único que hay es lo que el SDK puso", solo que "lo único que alguien más
 * pudo haber agregado o cambiado DESPUÉS de crearlo es publicado en otro
 * lado, nunca acá".
 */
export { TRACKING_SDK_WORKSPACE_NAME };

/** Mismo patrón que `client.getOrCreateDefaultWorkspace` (buscar por nombre, crear si no existe) pero con el nombre fijo de arriba. */
export async function getOrCreateSdkWorkspace(
  propertyAlias: string,
  credential?: ResolvedGtmCredential
): Promise<string> {
  const client = getGtmClientForCredential(credential);
  const property = await getProperty(propertyAlias);
  const workspaces = await client.listWorkspaces(property);
  const existing = workspaces.find((w) => w.name === TRACKING_SDK_WORKSPACE_NAME);
  if (existing?.workspaceId) return existing.workspaceId;
  return client.createWorkspace(property, TRACKING_SDK_WORKSPACE_NAME);
}

/**
 * Contenido fijo del tag del SDK (nunca generado por el modelo): el buzón de
 * arranque + la carga del SDK real, todo en un solo `<script>`.
 *
 * El buzón es lo que hace que el orden de los triggers alcance como garantía:
 * los tags de evento van en Page View y llaman a
 * `window.tracker.registerEvent`, que acá existe desde Init y encola en
 * `window.trackerQueue`; el SDK real vacía esa cola al arrancar
 * (`processTrackerQueue`). Si el SDK nunca carga (CDN bloqueado, adblock), la
 * cola se queda con items y el aviso de los 5 s lo dice por consola en vez de
 * perderse en silencio. La inyección se saltea si el SDK ya está corriendo
 * (`__trackingSdkDispatcher`, ej. el sitio también lo instaló por su cuenta):
 * mismo criterio idempotente que el resto del flujo.
 *
 * La primera línea (comentario HTML) lleva la marca
 * `TRACKING_SDK_INSTALL_MARKER`: es lo que distingue este tag de un tag de
 * evento (`isEventTagHtml`, mappers.ts). No borrar el comentario.
 */
export function buildTrackingSdkTagHtml(sdkUrl: string): string {
  return `<!-- SDK de Tracking ${APP_NAME} -->
${buildTrackingSdkScript(sdkUrl)}`;
}

/**
 * Snippet para la **instalación manual en el `<head>`** del sitio (la otra
 * opción que ve el usuario en el popup de instalación): preconnect +
 * dns-prefetch al host del SDK (para que el navegador abra la conexión antes de
 * pedir el archivo: el script se carga async y esa conexión es la que más
 * pesa), el mismo buzón + carga del SDK, y sin el comentario de marca (no es un
 * tag de GTM).
 */
export function buildTrackingSdkHeadSnippet(sdkUrl: string): string {
  const origin = sdkOriginOf(sdkUrl);
  const preconnect = origin
    ? `<link rel="preconnect" href="${origin}" crossorigin>\n<link rel="dns-prefetch" href="${origin}">\n`
    : '';
  // Sin el comentario de marca a propósito: `TRACKING_SDK_INSTALL_MARKER` es lo
  // que distingue el tag del SDK de un tag de evento dentro de GTM
  // (`isEventTagHtml`, mappers.ts), y este snippet no es un tag de GTM — lo que
  // se pega en el `<head>` del sitio. Incluirlo acá haría que ese texto viajara
  // al HTML del cliente sin ningún uso.
  return `${preconnect}${buildTrackingSdkScript(sdkUrl)}`;
}

/** Cuerpo del script del SDK (buzón de arranque + carga del archivo real). */
function buildTrackingSdkScript(sdkUrl: string): string {
  return `<script>!function(){window.trackerQueue=window.trackerQueue||[];window.tracker=window.tracker||{registerEvent:function(e){window.trackerQueue.push(["register",e])},track:function(e,t){window.trackerQueue.push(["track",e,t])},ecommerce:function(e,t,r){window.trackerQueue.push(["ecommerce",e,t,r])}};setTimeout(function(){window.trackerQueue&&window.trackerQueue.length&&console.warn("[tracking-sdk] el SDK no terminó de cargar: "+window.trackerQueue.length+" evento(s) sin registrar")},5e3);window.__trackingSdkDispatcher||function(){var e=document.createElement("script");e.src="${sdkUrl}";e.async=!0;(document.head||document.body||document.documentElement).appendChild(e)}()}();</script>`;
}

export type EnsureTrackingSdkInstalledResult =
  | { installed: false; reason: 'sdk-not-configured' }
  /**
   * No corresponde instalarlo (rol no confirmado, tracking, no gestionado o
   * solo nativo; ver `getSdkRoleBlockReason`): no se toca GTM.
   */
  | { installed: false; reason: TrackingSdkBlockReason }
  | {
      installed: true;
      alreadyExisted: boolean;
      /**
       * `true` sólo si esta llamada reescribió el html de un tag que ya estaba
       * en el workspace: las versiones anteriores instalaban sólo el
       * `<script src>` (sin buzón de arranque). Nunca implica publicar — el
       * cambio queda en el workspace (pedido explícito del usuario).
       */
      htmlRefreshed: boolean;
      tagId: string;
      triggerId: string;
      triggerCreated: boolean;
    };

export async function ensureTrackingSdkInstalled(
  propertyAlias: string,
  workspaceId: string,
  credential?: ResolvedGtmCredential
): Promise<EnsureTrackingSdkInstalledResult> {
  // El SDK lo sirve el Worker del espacio de la propiedad (`gtm/sdk-origin.ts`): sin espacio asociado no hay
  // URL que instalar, y no se toca GTM.
  const property = await getProperty(propertyAlias);
  const sdkUrl = trackingSdkUrlFor(property);
  if (!sdkUrl) {
    log.info({ propertyAlias }, 'la propiedad no tiene un espacio que sirva el SDK de tracking todavía');
    return { installed: false, reason: 'sdk-not-configured' };
  }
  // Última barrera: lo que va dentro del tag es exactamente la URL del espacio de esta propiedad.
  assertSdkUrlAllowed(sdkUrl, property);

  // Segunda barrera del punto único de decisión (tracking-sdk-hub.ts): solo
  // un constructor confirmado que admite el estilo `sdk` recibe el SDK. La
  // instalación automática, «Verificar SDK» y la herramienta del chat pasan
  // por acá. Solo acota; nunca instala de más.
  const blocked = await getSdkRoleBlockReason(propertyAlias);
  if (blocked) {
    log.info({ propertyAlias, reason: blocked }, 'el SDK de tracking no corresponde en esta propiedad: no se instala');
    return { installed: false, reason: blocked };
  }
  const client = getGtmClientForCredential(credential);

  // SOLO por nombre exacto — nunca "cualquier tag `html` que haya en el
  // workspace" (había un `exclusiveWorkspace: true` que hacía eso, con la
  // premisa de que un workspace recién creado para el SDK está "vacío"
  // salvo por lo que el propio SDK pusiera ahí). Bug real corregido
  // (2026-09-14, hallazgo del usuario contra "Sitio de prueba", GTM-PRUEBA01):
  // esa premisa es falsa — un workspace NUEVO de GTM no arranca vacío, es
  // una COPIA de todo lo que ya está publicado en el contenedor. En este
  // caso el contenedor ya tenía un tag Custom HTML preexistente y sin
  // relación (`HTML personalizado`, para ocultar un badge del builder del
  // sitio) — el fallback por tipo lo confundió con el SDK "renombrado",
  // nunca creó el tag/trigger real, y quedó guardado el tagId equivocado
  // como si fuera el del SDK. La tolerancia a rename/borrado ya no necesita
  // este mecanismo: `trackingSdkTagId` (gtm/client.ts, ver
  // sdk-install-and-publish.ts) identifica el tag del SDK por ID persistido
  // en la base, no por inspeccionar el workspace — un rename en GTM no lo
  // rompe (se sigue encontrando por ID en la última versión publicada), y
  // acá alcanza con el nombre exacto para el caso "se creó pero no se llegó
  // a publicar en una corrida anterior".
  const html = buildTrackingSdkTagHtml(sdkUrl);
  // El contenido es fijo y nuestro (nunca generado por el modelo), pero pasa
  // por el mismo validador que gtm_create_tag — mismo criterio de "primera
  // línea de defensa" de SECURITY.md, tanto al crear como al refrescar (ver
  // onboarding-routes.ts).
  const validation = validateCustomHTML(html);
  if (!validation.valid) {
    throw new AppError(
      'VALIDATION_ERROR',
      `El HTML del tag del SDK de tracking no pasó el validador: ${[...validation.errors, ...validation.warnings].join('; ')}`
    );
  }

  const existingTags = await client.listTags(property, workspaceId);
  // Comparación que tolera el prefijo legado `[Agent] `: los contenedores
  // reales donde el tag ya existe se crearon con ese prefijo (ver attribution.ts).
  const existing = existingTags.find((tag) => stripAgentPrefix(tag.name ?? '') === TRACKING_SDK_TAG_NAME);
  if (existing?.tagId) {
    const currentHtml = existing.parameter?.find((item) => item.key === 'html')?.value ?? '';
    if (currentHtml === html) {
      return {
        installed: true,
        alreadyExisted: true,
        htmlRefreshed: false,
        tagId: existing.tagId,
        triggerId: existing.firingTriggerId?.[0] ?? '',
        triggerCreated: false,
      };
    }

    // Refresco del contenido, nunca publicación: el tag ya está en el
    // workspace con el html viejo (sólo el `<script src>`, sin buzón de
    // arranque) y se lo deja actualizado ahí para que lo publique el flujo
    // normal (panel de Aprobación, ver docs/ARCHITECTURE.md 7.7). El trigger
    // no se toca — sigue siendo el de Init que ya tenía.
    const refreshed = await client.updateTag(
      property,
      workspaceId,
      existing.tagId,
      mergeTagPatch(existing, { parameter: [{ type: 'template', key: 'html', value: html }] })
    );
    log.info(
      { propertyAlias, workspaceId, tagId: refreshed.tagId ?? existing.tagId },
      'html del tag del SDK de tracking actualizado en el workspace (sin publicar)'
    );
    return {
      installed: true,
      alreadyExisted: true,
      htmlRefreshed: true,
      tagId: existing.tagId,
      triggerId: existing.firingTriggerId?.[0] ?? '',
      triggerCreated: false,
    };
  }

  const triggers = await client.listTriggers(property, workspaceId);
  // Comparación sin distinguir mayúsculas/minúsculas (hallazgo real,
  // 2026-09-14, "Sitio de prueba"): un trigger creado acá mismo con
  // `type: 'INIT'` volvió de un `listTriggers` posterior como `type: 'init'`
  // (minúsculas) — la API de GTM no es consistente con el casing entre
  // crear y listar. Comparar solo en mayúsculas (como hacía antes) puede
  // no volver a encontrar un trigger que la propia función acaba de crear,
  // y terminar creando un segundo trigger de inicialización de más.
  let initTrigger = triggers.find((trigger) => trigger.type?.toUpperCase() === 'INIT');
  let triggerCreated = false;
  if (!initTrigger?.triggerId) {
    initTrigger = await client.createTrigger(property, workspaceId, {
      name: TRACKING_SDK_TRIGGER_NAME,
      type: 'INIT',
    });
    if (!initTrigger.triggerId) {
      throw new AppError('GTM_API_ERROR', 'GTM no devolvió triggerId al crear el trigger de inicialización');
    }
    triggerCreated = true;
    await ensureAgentFolder(client, property, workspaceId, { triggerId: [initTrigger.triggerId] });
    await recordAgentEntity(propertyAlias, 'trigger', initTrigger.triggerId);
    log.info({ propertyAlias, workspaceId, triggerId: initTrigger.triggerId }, 'trigger "Initialization - All Pages" creado (no existía en el container)');
  }

  const payload = tagConfigToPayload({
    name: TRACKING_SDK_TAG_NAME,
    type: 'html',
    parameter: [{ type: 'template', key: 'html', value: html }],
    firingTriggerId: [initTrigger.triggerId],
  });
  const created = await client.createTag(property, workspaceId, payload);
  if (!created.tagId) {
    throw new AppError('GTM_API_ERROR', 'GTM no devolvió tagId al crear el tag del SDK de tracking');
  }

  await ensureAgentFolder(client, property, workspaceId, { tagId: [created.tagId] });
  await recordAgentEntity(propertyAlias, 'tag', created.tagId);

  log.info({ propertyAlias, workspaceId, tagId: created.tagId }, 'SDK de tracking instalado');
  return {
    installed: true,
    alreadyExisted: false,
    htmlRefreshed: false,
    tagId: created.tagId,
    triggerId: initTrigger.triggerId,
    triggerCreated,
  };
}

/**
 * Confirma que el ÚNICO cambio entre la última versión publicada y el
 * workspace actual es la adición del tag `tagId` (y, si el container no
 * tenía el trigger de inicialización, del trigger `triggerId` que se acaba
 * de crear para dispararlo) — ninguna otra entidad removida, modificada, ni
 * agregada. Es el guard que permite publicar el tag del SDK automáticamente
 * al conectar una propiedad (ver onboarding-routes.ts): solo en este caso
 * exacto el "clic humano" de conectar la propiedad puede considerarse una
 * revisión completa de lo que se va a publicar — cualquier otra cosa en el
 * diff (reconexión de una propiedad con actividad previa, un contenedor de
 * GTM que ya tenía tags configurados a mano) necesita el diff real del
 * panel de Aprobación, nunca se publica sola.
 */
export function isWorkspaceCleanExceptSdkInstall(
  diff: WorkspaceDiff,
  tagId: string,
  triggerId: string | null
): boolean {
  // El diff vacío ante un error de `versions.get` no es evidencia de que el
  // workspace esté limpio. El SDK es el único flujo de auto-publicación, así
  // que ante un live no disponible debe quedar detenido para revisión humana.
  if (diff.liveStatus === 'unavailable') return false;

  // Bug real corregido (2026-09-14, hallazgo del usuario contra "Sitio
  // de prueba", GTM-PRUEBA01): comparar `raw` tal cual devolvió la API
  // rompía esta función apenas el contenedor tenía CUALQUIER entidad
  // preexistente (el caso normal, no la excepción — acá, un tag Custom HTML
  // real y sin relación con el SDK). La causa: `diff.workspace.*` sale de
  // `workspaces.tags/triggers/variables.list` (trae `path`/`workspaceId`/
  // `tagManagerUrl`, metadata de esa vista) y `diff.live.*` sale de la
  // versión publicada (`versions.get`, sin esos campos) — para la MISMA
  // entidad, sin tocar un solo bit de su contenido real, el `raw` de un lado
  // y del otro nunca son estructuralmente idénticos. El guard veía eso como
  // "esta entidad preexistente cambió" y bloqueaba la auto-publicación
  // siempre. Se comparan solo los campos con contenido real.
  const WORKSPACE_ONLY_FIELDS = new Set(['path', 'workspaceId', 'tagManagerUrl']);
  const sameRaw = (a: unknown, b: unknown): boolean => {
    const strip = (raw: unknown): unknown => {
      if (typeof raw !== 'object' || raw === null) return raw;
      return Object.fromEntries(Object.entries(raw).filter(([key]) => !WORKSPACE_ONLY_FIELDS.has(key)));
    };
    return JSON.stringify(strip(a)) === JSON.stringify(strip(b));
  };

  const sameEntities = (a: { entityId: string; raw: unknown }[], b: { entityId: string; raw: unknown }[]): boolean => {
    if (a.length !== b.length) return false;
    const bById = new Map(b.map((entity) => [entity.entityId, entity]));
    return a.every((entity) => {
      const match = bById.get(entity.entityId);
      return match !== undefined && sameRaw(entity.raw, match.raw);
    });
  };

  if (!sameEntities(diff.live.variables, diff.workspace.variables)) return false;

  const liveTriggerIds = new Set(diff.live.triggers.map((trigger) => trigger.entityId));
  const workspaceTriggerIds = new Set(diff.workspace.triggers.map((trigger) => trigger.entityId));

  // Ningún trigger removido.
  for (const id of liveTriggerIds) {
    if (!workspaceTriggerIds.has(id)) return false;
  }

  const liveTriggerById = new Map(diff.live.triggers.map((trigger) => [trigger.entityId, trigger]));
  for (const trigger of diff.workspace.triggers) {
    if (trigger.entityId === triggerId) continue; // el trigger de inicialización, se espera que sea nuevo
    const liveTrigger = liveTriggerById.get(trigger.entityId);
    if (!liveTrigger) return false; // otro trigger nuevo distinto del de inicialización
    if (!sameRaw(trigger.raw, liveTrigger.raw)) return false; // un trigger existente cambió
  }
  // Si se esperaba un trigger nuevo (se creó), tiene que estar; si no se esperaba (ya existía), no debe haber ninguno nuevo.
  if (triggerId !== null && !workspaceTriggerIds.has(triggerId)) return false;

  const liveTagIds = new Set(diff.live.tags.map((tag) => tag.entityId));
  const workspaceTagIds = new Set(diff.workspace.tags.map((tag) => tag.entityId));

  // Ningún tag removido.
  for (const id of liveTagIds) {
    if (!workspaceTagIds.has(id)) return false;
  }

  const liveTagById = new Map(diff.live.tags.map((tag) => [tag.entityId, tag]));
  for (const tag of diff.workspace.tags) {
    if (tag.entityId === tagId) continue; // el tag del SDK, se espera que sea nuevo
    const liveTag = liveTagById.get(tag.entityId);
    if (!liveTag) return false; // otro tag nuevo distinto del SDK
    if (!sameRaw(tag.raw, liveTag.raw)) return false; // un tag existente cambió
  }

  return workspaceTagIds.has(tagId) && !liveTagIds.has(tagId);
}
