/**
 * Trigger de los tags de EVENTO (los que llaman a `window.tracker.registerEvent(...)`, ver
 * sdk/README.md). Van en **Page View** (`type: 'PAGEVIEW'`).
 *
 * Se rechazan **Init** y el de consentimiento: corren antes que el tag del SDK o a la vez. Dom
 * Ready, Window Loaded y los triggers de interacción se respetan, porque la secuencia `gtm.js` →
 * `gtm.dom` → `gtm.load` es fija e Init siempre va antes.
 *
 * El tag del SDK instala en Init el buzón de arranque (`window.trackerQueue` y `window.tracker`, con los
 * tres métodos que encolan). Su `<script src>` es asíncrono y puede llegar después del tag de evento: el
 * `registerEvent` del buzón encola la llamada y el SDK vacía la cola al arrancar (`processTrackerQueue`).
 * La garantía es estructural, no una espera. Si el SDK nunca carga (CDN bloqueado, adblock), el propio
 * tag del SDK avisa por consola a los 5 s.
 *
 * Lo comprueba el servidor y no el modelo.
 */
import type { tagmanager_v2 } from 'googleapis';
import { ensureAgentFolder, recordAgentEntity } from './attribution.js';
import type { GtmClient, GtmPropertyRecord } from './client.js';
import { isEventTagHtml } from './mappers.js';
import { AppError } from '../lib/errors.js';
import { childLogger } from '../lib/logger.js';

const log = childLogger('gtm.event-tag-trigger');

/** Nombre del trigger que creamos si el contenedor no tiene uno reutilizable. */
export const EVENT_TAG_TRIGGER_NAME = 'Page View - All Pages';

/** Mismo casing tolerante que `tracking-sdk-install.ts`: la API no es consistente entre `create` y `list`. */
const isTriggerType = (type: string | null | undefined, expected: string): boolean =>
  (type ?? '').toUpperCase() === expected.toUpperCase();

/** «Consent Initialization» e «Initialization» integrados: GTM no los incluye al listar los triggers. */
const BUILT_IN_BEFORE_SDK = ['2147479572', '2147479573'];

/** «All Pages», que GTM tampoco incluye al listar: es un Page View sin condiciones y sirve tal cual. */
const BUILT_IN_ALL_PAGES = '2147479553';

/**
 * Si el trigger dispara antes de que exista `window.tracker`: un tag de evento ahí tiraría
 * `TypeError: ... reading 'registerEvent'`.
 */
export const firesBeforeSdk = (triggerId: string, type: string | null | undefined): boolean =>
  BUILT_IN_BEFORE_SDK.includes(triggerId) || isTriggerType(type, 'INIT') || isTriggerType(type, 'CONSENTINIT');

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
  /** Presente solo si se creó el trigger en esta llamada (para mover a la carpeta del agente/atribuir). */
  createdTriggerId?: string;
  /** Presente si se reemplazó el trigger pedido por el de Page View (era Init o un id que no existe). */
  replacedTriggerIds?: string[];
}

/**
 * Devuelve los `firingTriggerId` que el tag debe usar de verdad: los mismos
 * que pidió el modelo si son triggers resolubles en el workspace, o el trigger
 * "Page View - All Pages" (existente sin filtros, o creado aquí) si el tag es de evento y no trae uno que exista.
 * Lanza si alguno dispara antes que el SDK.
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
  if (requested.some((id) => firesBeforeSdk(id, byId.get(id)?.type))) {
    throw new AppError(
      'VALIDATION_ERROR',
      'Un tag que registra eventos en el SDK no puede activarse al iniciar la página: el SDK todavía no existe. Manda en firingTriggerId un trigger de Page View, Dom Ready o de interacción.'
    );
  }
  // Un id que no resuelve contra el workspace (stale, de otro workspace o
  // inventado) no se conserva: un firingTriggerId inexistente es un tag que
  // nunca dispara, y el error de GTM al crear el tag sería mucho menos claro
  // que reemplazarlo acá.
  const validIds = requested.filter((id) => id === BUILT_IN_ALL_PAGES || byId.has(id));

  if (validIds.length > 0) {
    const replacedTriggerIds = requested.filter((id) => !validIds.includes(id));
    return replacedTriggerIds.length > 0
      ? { firingTriggerIds: validIds, replacedTriggerIds }
      : { firingTriggerIds: validIds };
  }

  // Sin trigger propio resoluble: hace falta el de Page View.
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
      throw new AppError(
        'GTM_API_ERROR',
        'Google Tag Manager no confirmó el trigger de vista de página. Repite el pedido.'
      );
    }
    pageViewTriggerId = created.triggerId;
    createdTriggerId = created.triggerId;
    await ensureAgentFolder(client, property, workspaceId, { triggerId: [pageViewTriggerId] });
    await recordAgentEntity(propertyAlias, 'trigger', pageViewTriggerId);
  }

  log.warn(
    { propertyAlias, workspaceId, requested, pageViewTriggerId, created: Boolean(createdTriggerId) },
    'tag de evento sin un trigger que exista: se usó "Page View - All Pages"'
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
