import { z } from 'zod';
import { withCancellableBrowser } from '../../browser/cancellable.js';
import { markPendingItemsRejected, recordRejection } from '../../approval/rejections.js';
import { getProperty } from '../../gtm/client.js';
import { findConfirmedContractForItem } from '../../gtm/contracts.js';
import { getPendingItem, listPendingItemsForWorkspace } from '../../gtm/pending-items.js';
import { resolveWorkspaceId } from '../../gtm/workspace-resolution.js';
import { AppError } from '../../lib/errors.js';
import { assertPublicHttpUrl } from '../../lib/ssrf-guard.js';
import { approveBlockedItem, describeBlockedItem, runQa } from '../../qa/service.js';
import type { PendingItem } from '../../store/state.js';
import { hideCode, revealCode } from '../preview-access.js';
import { containerQaConfigSchema, entityRefSchema, eventConfigSchema, interactionSchema, qaSpecSchema, qaSuiteItemSchema } from '../schemas.js';
import { aliasParam, idParam, pageParams, paginate, workspaceParam, type Registrar } from '../tool.js';
import { observePage } from '../../browser/page-observer.js';
import * as browser from '../tools/browser.tools.js';
import * as gtm from '../tools/gtm.tools.js';

const siteParam = z.string().url().max(2_000);

const STATUS: Record<PendingItem['qaStatus'], string> = {
  pending: 'Sin probar',
  approved: 'Aprobado',
  in_review: 'Con un problema por revisar',
  paused: 'En pausa',
  manual_required: 'El sitio bloqueó la prueba',
};

const summary = (item: PendingItem) => ({
  id: item.id,
  entityType: item.entityType,
  entityId: item.entityId,
  entityName: item.entityName,
  workspaceId: item.workspaceId,
  requestedAt: item.requestedAt,
  qaStatus: item.qaStatus,
  statusText: item.rejectedAt ? 'Rechazado' : STATUS[item.qaStatus],
  reviewedAt: item.reviewedAt,
  note: item.rejectedNote ?? item.manualApprovalNote,
});

export function registerQaTools(tool: Registrar): void {
  tool('gtm_register_pending_item', {
    title: 'Registrar para el QA',
    description:
      'Anota un tag recién creado o modificado con la prueba que necesita. Úsala siempre que cambie su configuración; no hace falta para renombrar, pausar o borrar. parameterDescriptions explica en palabras simples cada parámetro. discoverySessionId es el sessionId de browser_find_element y adjunta la captura. Después corre gtm_run_qa.',
    input: {
      propertyAlias: aliasParam,
      workspaceId: workspaceParam,
      entity: entityRefSchema,
      qaSpec: qaSpecSchema,
      parameterDescriptions: z.record(z.string(), z.string().max(200)).optional(),
      discoverySessionId: idParam.optional(),
    },
    access: 'local',
    run: async ({ propertyAlias, workspaceId, entity, qaSpec, parameterDescriptions, discoverySessionId }) => {
      await assertPublicHttpUrl(qaSpec.baseUrl);
      await resolveWorkspaceId(propertyAlias, workspaceId);
      const { registered } = await gtm.gtm_register_pending_item(propertyAlias, workspaceId, entity, qaSpec, parameterDescriptions, discoverySessionId);
      return registered > 0 ? { registered } : { registered, note: 'Ningún tag usa esa entidad, así que no hay nada que probar.' };
    },
  });

  tool('gtm_list_pending_items', {
    title: 'Ver pendientes',
    description: 'Lista los tags anotados para el QA y su estado.',
    input: { propertyAlias: aliasParam, workspaceId: workspaceParam.optional(), ...pageParams },
    access: 'read',
    run: async ({ propertyAlias, workspaceId, ...page }) => {
      const workspace = workspaceId ?? (await getProperty(propertyAlias)).activeWorkspaceId;
      if (!workspace) return paginate([], page);
      return paginate((await listPendingItemsForWorkspace(propertyAlias, workspace)).map(summary), page);
    },
  });

  tool('gtm_get_pending_item', {
    title: 'Ver un pendiente',
    description: 'Muestra la prueba, el último resultado y las evidencias de un pendiente.',
    input: { itemId: idParam },
    access: 'read',
    run: async ({ itemId }) => {
      const item = await getPendingItem(itemId);
      return { ...item, statusText: summary(item).statusText };
    },
  });

  tool('gtm_run_qa', {
    title: 'Probar en el sitio',
    description:
      'Corre el QA completo: crea una versión de prueba, abre el sitio en un navegador, repite las acciones y comprueba que cada evento salga con sus datos. No envía nada a las plataformas. Sin itemIds prueba todo lo que falta aprobar. Puede tardar varios minutos.',
    input: { propertyAlias: aliasParam, workspaceId: workspaceParam.optional(), itemIds: z.array(idParam).min(1).max(50).optional() },
    access: 'write',
    ownLock: true,
    run: async ({ propertyAlias, workspaceId, itemIds }, context) => {
      const workspace = await resolveWorkspaceId(propertyAlias, workspaceId);
      const items = itemIds ?? (await listPendingItemsForWorkspace(propertyAlias, workspace)).map((item) => item.id);
      const contracts = await Promise.all(items.map(findConfirmedContractForItem));
      const partners = new Set(contracts.flatMap((contract) => (contract ? [contract.emitterProperty, contract.receiverProperty] : [])));
      partners.delete(propertyAlias);
      for (const partner of partners) await context.allowWrites(partner);
      return runQa(propertyAlias, { workspaceId: workspace, itemIds }, context.operation);
    },
  });

  tool('gtm_approve_blocked_qa', {
    title: 'Aprobar a mano',
    description:
      'Para un pendiente que el QA no pudo probar porque el sitio lo bloqueó. La persona lo comprueba con la vista previa de GTM y escribe en un diálogo cómo lo hizo. No sirve para uno que falló.',
    input: { propertyAlias: aliasParam, itemId: idParam },
    access: 'local',
    run: async ({ propertyAlias, itemId }, { ask, email }) => {
      const { item, summary: tested } = await describeBlockedItem(propertyAlias, itemId);
      const by = await email();
      const { note } = await ask({
        message: `«${item.entityName}», en ${propertyAlias}\n\n${tested}\n\nEl sitio bloqueó la prueba automática. Apruébalo solo si lo comprobaste con la vista previa de GTM.`,
        confirm: 'Lo probé y funciona',
        note: 'Cómo lo comprobaste',
      });
      await approveBlockedItem(propertyAlias, itemId, note, by);
      return { approved: itemId, note };
    },
  });

  tool('gtm_reject_pending_items', {
    title: 'Rechazar pendientes',
    description: 'Marca pendientes como rechazados, con el motivo que dio la persona. No entran en la próxima versión hasta que se corrijan. Sin itemIds rechaza todos los del workspace.',
    input: { propertyAlias: aliasParam, note: z.string().trim().min(3).max(500), workspaceId: workspaceParam.optional(), itemIds: z.array(idParam).min(1).max(200).optional() },
    access: 'local',
    destructive: true,
    run: async ({ propertyAlias, note, workspaceId, itemIds }, { email }) => {
      const workspace = await resolveWorkspaceId(propertyAlias, workspaceId);
      const known = new Set((await listPendingItemsForWorkspace(propertyAlias, workspace)).map((item) => item.id));
      if (itemIds?.some((id) => !known.has(id))) throw new AppError('VALIDATION_ERROR', 'Algún pendiente ya no está en esa lista. Vuelve a consultarla.');
      const rejectedBy = await email();
      await markPendingItemsRejected({ propertyAlias, workspaceId: workspace, itemIds, note });
      await recordRejection({ propertyAlias, workspaceId: workspace, rejectedBy, note });
      return { items: (await listPendingItemsForWorkspace(propertyAlias, workspace)).filter((item) => item.rejectedAt).map(summary) };
    },
  });

  tool('gtm_quick_preview_check', {
    title: 'Revisar que compile',
    description: 'Comprueba que el workspace compile en GTM, sin crear una versión. No reemplaza el QA.',
    input: { propertyAlias: aliasParam, workspaceId: workspaceParam },
    access: 'read',
    run: ({ propertyAlias, workspaceId }) => gtm.gtm_quick_preview_check(propertyAlias, workspaceId),
  });

  tool('gtm_bind_qa_environment', {
    title: 'Preparar la vista previa',
    description: 'Prepara en solo lectura el environment latest, que sirve la última versión creada. gtm_run_qa ya lo hace solo: úsala únicamente para una prueba suelta con browser_run_qa_suite.',
    input: { propertyAlias: aliasParam, containerVersionId: workspaceParam },
    access: 'read',
    run: async ({ propertyAlias, containerVersionId }) => {
      const { authorizationCode, ...binding } = await gtm.gtm_bind_qa_environment(propertyAlias, containerVersionId);
      return { ...binding, authorizationCode: hideCode(authorizationCode) };
    },
  });

  tool('browser_preview_event_config', {
    title: 'Probar un evento sin tocar GTM',
    description:
      'Prueba un evento del SDK en el sitio antes de crear su tag: carga el SDK, registra el evento, repite las acciones y comprueba que llegue a la capa de datos. Si falla, corrige y vuelve a probar; no crees el tag. Si devuelve un bloqueo del sitio, no lo reintentes.',
    input: { baseUrl: siteParam, eventConfig: eventConfigSchema, interactions: z.array(interactionSchema).max(50), expectedEvent: z.string().max(200) },
    access: 'read',
    run: ({ baseUrl, eventConfig, interactions, expectedEvent }, context) =>
      withCancellableBrowser('qa', context.signal, () => browser.browser_preview_event_config(baseUrl, eventConfig, interactions, expectedEvent)),
  });

  tool('browser_find_element', {
    title: 'Buscar un elemento',
    description:
      "Busca en el sitio lo que describió la persona, en palabras simples: un botón, enlace, campo, lista, casilla o formulario. mode 'single' (por defecto) busca uno; 'pattern' busca un componente repetido (todos los productos, los enlaces del pie) y devuelve un selector que los cubre a todos. Revisa section antes de darlo por bueno. Si hay varios o ninguno, no elijas: pide más detalle o muestra browser_screenshot. Si devuelve blocked, no lo reintentes en ese sitio.",
    input: { baseUrl: siteParam, description: z.string().trim().min(1).max(500), mode: z.enum(['single', 'pattern']).optional() },
    access: 'read',
    run: ({ baseUrl, description, mode }, context) => withCancellableBrowser('qa', context.signal, () => browser.browser_find_element(baseUrl, description, mode)),
  });

  tool('browser_observe_page', {
    title: 'Mirar qué hace la página por dentro',
    description:
      'Abre el sitio y devuelve lo que no se ve en pantalla: qué guarda en localStorage, sessionStorage y cookies (nombres y forma, nunca valores), qué pide a su servidor, qué mensajes recibe de otras ventanas o iframes, qué eventos envía a la capa de datos y qué avisos o errores aparecen. Con interactions repite acciones y dice qué cambió después: un dato que subió, una ruta nueva, un pedido, un aviso. Úsala para elegir la señal de un evento cuando un clic no alcanza, por ejemplo para medir un resultado y no un intento. No envía datos a las plataformas.',
    input: { baseUrl: siteParam, interactions: z.array(interactionSchema).max(50).optional() },
    access: 'read',
    run: ({ baseUrl, interactions }, context) => withCancellableBrowser('qa', context.signal, () => observePage(baseUrl, interactions, { signal: context.signal })),
  });

  tool('browser_run_qa_suite', {
    title: 'Correr pruebas sueltas',
    description: 'Corre pruebas contra un environment preparado con gtm_bind_qa_environment. Para probar pendientes usa gtm_run_qa, que guarda el resultado.',
    input: {
      baseUrl: siteParam,
      authorizationCode: z.string().describe('La referencia que devolvió gtm_bind_qa_environment.'),
      environmentId: idParam,
      items: z.array(qaSuiteItemSchema).min(1).max(50),
      containerConfigs: z.record(z.string(), containerQaConfigSchema).optional(),
    },
    access: 'read',
    run: (config, context) => {
      const containerConfigs =
        config.containerConfigs &&
        Object.fromEntries(Object.entries(config.containerConfigs).map(([id, item]) => [id, { ...item, authorizationCode: revealCode(item.authorizationCode) }]));
      const real = { ...config, authorizationCode: revealCode(config.authorizationCode), containerConfigs };
      return withCancellableBrowser('qa', context.signal, () => browser.browser_run_qa_suite(real));
    },
  });

  tool('browser_get_datalayer', {
    title: 'Ver la capa de datos',
    description: 'Devuelve la capa de datos de una sesión de prueba.',
    input: { sessionId: idParam },
    access: 'read',
    run: ({ sessionId }) => browser.browser_get_datalayer(sessionId),
  });

  tool('browser_get_network_calls', {
    title: 'Ver los envíos',
    description: 'Devuelve los pedidos de red de una sesión de prueba cuya dirección contiene filter.',
    input: { sessionId: idParam, filter: z.string().max(300) },
    access: 'read',
    run: ({ sessionId, filter }) => browser.browser_get_network_calls(sessionId, filter),
  });

  tool('browser_screenshot', {
    title: 'Tomar una captura',
    description: 'Guarda una captura de una sesión de prueba y devuelve su ruta.',
    input: { sessionId: idParam },
    access: 'read',
    run: ({ sessionId }) => browser.browser_screenshot(sessionId),
  });
}
