/**
 * Trigger de disparo de los tags de EVENTO (los que llaman a
 * `window.tracker.registerEvent(...)`, ver sdk/README.md).
 *
 * Decisión (pedido explícito del usuario, 2026-09-17): los tags de evento van
 * en **Page View** (`type: 'PAGEVIEW'`) — probado en vivo por el usuario y
 * funciona: `gtm.js` ejecuta primero los tags de Init (ahí está el tag del SDK)
 * y recién después los de Page View. Sólo se reemplaza **Init**, que corre en el
 * mismo instante del `gtm.js` y puede disparar antes que el propio tag del SDK.
 * **Dom Ready se respeta** si el modelo lo pide (también funciona: Init es
 * anterior en la secuencia fija `gtm.js` → `gtm.dom` → `gtm.load`), igual que
 * Window Loaded y cualquier trigger de interacción.
 *
 * Por qué alcanza con el orden de los triggers (ya no hay guardia en el tag de
 * evento): el tag del SDK instala el buzón de arranque (`window.trackerQueue` +
 * `window.tracker` con los tres métodos que encolan) en el trigger de Init, y su
 * `<script src>` es asíncrono, así que el SDK real puede llegar después del tag
 * de evento — no importa: el `registerEvent` del buzón encola la llamada y el
 * SDK vacía la cola al arrancar (`processTrackerQueue`). La garantía es
 * estructural, no una espera.
 *
 * Costo conocido: si el SDK todavía no llegó, el `registerEvent` del tag queda
 * encolado (nunca se pierde) y se aplica apenas arranca el SDK; si nunca carga
 * (CDN bloqueado, adblock), la cola se queda con items y el propio tag del SDK
 * avisa por consola a los 5 s.
 *
 * La resolución es determinista y del lado del backend a propósito (el modelo
 * no elige el trigger de un tag de evento: Init se reemplaza acá y se deja
 * registro en el log) — mismo criterio que el resto de los guards del flujo
 * ("no dejarle al criterio del modelo" lo que el sistema puede garantizar
 * solo).
 */
import type { tagmanager_v2 } from 'googleapis';
import { withAgentPrefix, ensureAgentFolder, recordAgentEntity } from './attribution.js';
import type { GtmClient, GtmPropertyRecord } from './client.js';
import { isEventTagHtml } from './mappers.js';
import { AppError } from '../lib/errors.js';
import { childLogger } from '../lib/logger.js';

const log = childLogger('gtm.event-tag-trigger');

/** Nombre del trigger que creamos si el contenedor no tiene uno reutilizable. */
export const EVENT_TAG_TRIGGER_NAME = withAgentPrefix('Page View - All Pages');

/** Mismo casing tolerante que `tracking-sdk-install.ts`: la API no es consistente entre `create` y `list`. */
const isTriggerType = (type: string | null | undefined, expected: string): boolean =>
  (type ?? '').toUpperCase() === expected.toUpperCase();

/**
 * Único trigger que se reemplaza: **Init**, que corre en el mismo instante del
 * `gtm.js` y puede disparar antes que el propio tag del SDK (el que define el
 * buzón de arranque) — ahí el tag de evento tiraría
 * `TypeError: ... reading 'registerEvent'`. Page View, Dom Ready, Window Loaded
 * y los triggers de interacción se respetan: en todos ellos el buzón ya existe
 * (Init es anterior en la secuencia fija de GTM).
 */
const BEFORE_SDK_TRIGGER_TYPES = ['INIT'];

const isBeforeSdkTrigger = (type: string | null | undefined): boolean =>
  BEFORE_SDK_TRIGGER_TYPES.some((candidate) => isTriggerType(type, candidate));

/**
 * ¿El tag es un tag de evento (registra eventos en el SDK)? Siempre por el
 * HTML, nunca por el nombre: contiene `window.tracker` y no lleva la marca del
 * tag de instalación del SDK (`TRACKING_SDK_INSTALL_MARKER`, ver `mappers.ts`).
 * La definición vive en `mappers.ts` y acá se re-exporta para los
 * consumidores/tests que ya la importaban de este módulo.
 */
export { isEventTagHtml } from './mappers.js';

export interface ResolveEventTagFiringTriggerResult {
  firingTriggerIds: string[];
  /** Presente sólo si se creó el trigger en esta llamada (para mover a la carpeta del agente/atribuir). */
  createdTriggerId?: string;
  /** Presente si se reemplazó el trigger pedido por el de Dom Ready (un trigger de gtm.js, o un id irresoluble). */
  replacedTriggerIds?: string[];
}

/**
 * Devuelve los `firingTriggerId` que el tag debe usar de verdad: los mismos
 * que pidió el modelo si ya son triggers posteriores resolubles en el workspace,
 * o el trigger de "[Agent] Dom Ready - All Pages" (existente sin filtros, o creado
 * acá) si el tag es de evento y venía apuntado a la inicialización (o a un id
 * que no existe en el workspace).
 */
export async function resolveEventTagFiringTrigger(
  client: GtmClient,
  property: GtmPropertyRecord,
  propertyAlias: string,
  workspaceId: string,
  html: string | null | undefined,
  firingTriggerIds: string[] | null | undefined
): Promise<ResolveEventTagFiringTriggerResult> {
  const requested = (firingTriggerIds ?? []).filter((id) => id !== '');
  if (!isEventTagHtml(html)) return { firingTriggerIds: requested };

  const triggers = await client.listTriggers(property, workspaceId);
  const byId = new Map(triggers.map((trigger) => [trigger.triggerId ?? '', trigger]));
  // Un id que no resuelve contra el workspace (stale, de otro workspace o
  // inventado) no se conserva: un firingTriggerId inexistente es un tag que
  // nunca dispara, y el error de GTM al crear el tag sería mucho menos claro
  // que reemplazarlo acá. Init tampoco (ver `BEFORE_SDK_TRIGGER_TYPES`). Page
  // View, Dom Ready, Window Loaded y los triggers de interacción (Click, Custom
  // Event, Form Submit, etc.) se respetan tal cual.
  const validIds = requested.filter((id) => byId.has(id) && !isBeforeSdkTrigger(byId.get(id)?.type));

  if (validIds.length > 0) {
    const replacedTriggerIds = requested.filter((id) => !validIds.includes(id));
    return replacedTriggerIds.length > 0
      ? { firingTriggerIds: validIds, replacedTriggerIds }
      : { firingTriggerIds: validIds };
  }

  // Sin trigger propio resoluble (o sólo Init): hace falta el de Page View.
  const reusable = triggers.find(
    (trigger) => isTriggerType(trigger.type, 'PAGEVIEW') && (trigger.filter?.length ?? 0) === 0
  );

  let pageViewTriggerId = reusable?.triggerId ?? '';
  let createdTriggerId: string | undefined;
  if (!pageViewTriggerId) {
    const created = await client.createTrigger(property, workspaceId, {
      name: EVENT_TAG_TRIGGER_NAME,
      type: 'PAGEVIEW',
    });
    if (!created.triggerId) {
      throw new AppError('GTM_API_ERROR', 'GTM no devolvió triggerId al crear el trigger "Page View - All Pages"');
    }
    pageViewTriggerId = created.triggerId;
    createdTriggerId = created.triggerId;
    await ensureAgentFolder(client, property, workspaceId, { triggerId: [pageViewTriggerId] });
    await recordAgentEntity(propertyAlias, 'trigger', pageViewTriggerId);
  }

  log.warn(
    { propertyAlias, workspaceId, requested, pageViewTriggerId, created: Boolean(createdTriggerId) },
    'tag de evento apuntado a un trigger de gtm.js — se reemplazó por "[Agent] Page View - All Pages"'
  );

  return {
    firingTriggerIds: [pageViewTriggerId],
    createdTriggerId,
    replacedTriggerIds: requested.length > 0 ? requested : undefined,
  };
}

/** Extrae el `html` de un payload de tag ya armado (mismo criterio que `approval/diff.ts`). */
export function tagHtmlFromPayload(tag: tagmanager_v2.Schema$Tag): string {
  return tag.parameter?.find((item) => item.key === 'html')?.value ?? '';
}
