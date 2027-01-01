import { z } from 'zod';
import { withCancellableBrowser } from '../../browser/cancellable.js';
import { markPendingItemsRejected, recordRejection } from '../../approval/rejections.js';
import { getProperty } from '../../gtm/client.js';
import { getPendingItem, listPendingItemsForWorkspace } from '../../gtm/pending-items.js';
import { resolveWorkspaceId } from '../../gtm/workspace-resolution.js';
import { containerLabel, dialogText } from '../../lib/dialog.js';
import { AppError } from '../../lib/errors.js';
import { assertPublicHttpUrl } from '../../lib/ssrf-guard.js';
import { approveBlockedItems, describeBlockedItems, qaPartners, runQa } from '../../qa/service.js';
import { gtm_get_requirement, gtm_open_requirement, onQaApproved } from '../../requirements/index.js';
import type { PendingItem } from '../../store/state.js';
import { hideCode, revealCode } from '../preview-access.js';
import { cleanResult } from '../../qa/clean-value.js';
import { confirmSites, visitedUrls } from '../sites.js';
import {
  containerQaConfigSchema,
  entityRefSchema,
  eventConfigSchema,
  interactionSchema,
  qaSpecSchema,
  qaSuiteItemSchema,
  simulateSchema,
} from '../schemas.js';
import { aliasParam, idParam, pageParams, paginate, workspaceParam, type Registrar } from '../tool.js';
import { observePage } from '../../browser/page-observer.js';
import { inventoryRoutes } from '../../browser/route-inventory.js';
import * as browser from '../tools/browser.tools.js';
import * as gtm from '../tools/gtm.tools.js';

const siteParam = z.string().url().max(2_000);

const STATUS: Record<PendingItem['qaStatus'], string> = {
  pending: 'Sin probar',
  approved: 'Aprobado',
  in_review: 'Con un problema por revisar',
  paused: 'Pausado',
  manual_required: 'No se pudo comprobar',
};

const summary = (item: PendingItem) => ({
  id: item.id,
  entityType: item.entityType,
  entityId: item.entityId,
  entityName: item.entityName,
  workspaceId: item.workspaceId,
  requirementId: item.requirementId,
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
      requirementId: z.string().max(120).optional().describe('El que devolvió gtm_open_requirement.'),
      parameterValues: z
        .record(
          z.string(),
          z.strictObject({
            values: z.array(z.string().max(200)).max(50),
            coverage: z.enum(['all', 'examples', 'unconfirmed']),
          })
        )
        .optional()
        .describe('Valores posibles de cada parámetro, sin datos personales.'),
    },
    access: 'local',
    run: async (
      {
        propertyAlias,
        workspaceId,
        entity,
        qaSpec,
        parameterDescriptions,
        discoverySessionId,
        requirementId,
        parameterValues,
      },
      context
    ) => {
      await confirmSites(context, visitedUrls(qaSpec.baseUrl, qaSpec.interactions));
      await assertPublicHttpUrl(qaSpec.baseUrl);
      await resolveWorkspaceId(propertyAlias, workspaceId);
      // Con un id que no existe, el cambio quedaría fuera de su requerimiento sin avisar.
      if (requirementId) await gtm_get_requirement((await getProperty(propertyAlias)).client, requirementId);
      const requirement: [{ requirementId?: string; parameterValues?: typeof parameterValues }] | [] =
        requirementId || parameterValues ? [{ requirementId, parameterValues }] : [];
      const { registered } = await gtm.gtm_register_pending_item(
        propertyAlias,
        workspaceId,
        entity,
        qaSpec,
        parameterDescriptions,
        discoverySessionId,
        ...requirement
      );
      return registered > 0
        ? { registered }
        : { registered, note: 'Ningún tag usa esa entidad, así que no hay nada que probar.' };
    },
  });

  tool('gtm_open_requirement', {
    title: 'Abrir un requerimiento',
    description:
      'Abre la carpeta del pedido en las notas del cliente, o retoma una con requirementId. Ábrelo antes de crear o cambiar eventos, sin preguntar la descripción (de tres a cinco palabras).',
    input: {
      client: z.string().trim().min(1).max(80),
      description: z.string().trim().min(3).max(120),
      ticket: z.string().trim().max(40).optional(),
      requestedBy: z.string().trim().max(100).optional(),
      routes: z.array(z.string().max(500)).max(100).optional(),
      requirementId: z.string().max(120).optional(),
    },
    access: 'local',
    run: (input) => gtm_open_requirement(input),
  });

  tool('gtm_get_requirement', {
    title: 'Ver requerimientos',
    description:
      'Sin requirementId, los requerimientos del cliente. Con él, sus eventos, qué creó, qué cambió y cómo revertirlo.',
    input: { client: z.string().trim().min(1).max(80), requirementId: z.string().max(120).optional() },
    access: 'read',
    run: ({ client, requirementId }) => gtm_get_requirement(client, requirementId),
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
    input: {
      propertyAlias: aliasParam,
      workspaceId: workspaceParam.optional(),
      itemIds: z.array(idParam).min(1).max(50).optional(),
    },
    access: 'write',
    ownLock: true,
    ownConfirmation: true,
    run: async ({ propertyAlias, workspaceId, itemIds }, context) => {
      const workspace = await resolveWorkspaceId(propertyAlias, workspaceId);
      const items =
        itemIds ??
        (await listPendingItemsForWorkspace(propertyAlias, workspace))
          .filter((item) => item.rejectedAt === null)
          .map((item) => item.id);
      await context.allowWrites(propertyAlias, ...(await qaPartners(propertyAlias, items)));
      const report = await runQa(propertyAlias, { workspaceId: workspace, itemIds }, context.operation);
      const approved = report.items.filter((item) => item.status === 'approved').map((item) => item.itemId);
      return approved.length > 0 ? { ...report, notes: await onQaApproved(approved) } : report;
    },
  });

  tool('gtm_approve_blocked_qa', {
    title: 'Aprobar a mano',
    description:
      'Para pendientes que el QA no pudo probar porque el sitio los bloqueó. Manda en una sola llamada todos los que la persona comprobó con la vista previa de GTM: en un diálogo ve cada prueba y escribe una vez cómo lo hizo. Lo que no se puede aprobar queda en excluded, con su motivo. No sirve para uno que falló.',
    input: { propertyAlias: aliasParam, itemIds: z.array(idParam).min(1).max(20) },
    access: 'local',
    run: async ({ propertyAlias, itemIds }, { ask, email }) => {
      const { ready, excluded } = await describeBlockedItems(propertyAlias, itemIds);
      const reasons = excluded.map(
        (item) =>
          `${item.entityName ? `«${dialogText(item.entityName)}»` : dialogText(item.itemId)}: ${dialogText(item.reason, 200)}`
      );
      if (ready.length === 0)
        throw new AppError('VALIDATION_ERROR', `No hay ninguna prueba para aprobar. ${reasons.join(' ')}`);
      const by = await email();
      const property = await getProperty(propertyAlias);
      const isOne = ready.length === 1;
      const { note } = await ask({
        message: [
          isOne
            ? '¿Aprobar 1 prueba que no se pudo comprobar?'
            : `¿Aprobar ${ready.length} pruebas que no se pudieron comprobar?`,
          `Propiedad: ${dialogText(propertyAlias, 80)} (${containerLabel(property)})`,
          ...ready.map((item) => `«${dialogText(item.entityName)}»\n${item.summary}`),
          ...(reasons.length > 0 ? [`Quedan fuera:\n${reasons.join('\n')}`] : []),
          isOne
            ? 'Apruébala solo si la comprobaste con la vista previa de GTM.'
            : 'Aprueba solo si comprobaste cada una con la vista previa de GTM. La nota vale para todas.',
        ].join('\n\n'),
        confirm: isOne ? 'La probé y funciona' : 'Las probé todas y funcionan',
        note: 'Cómo lo comprobaste',
      });
      const result = await approveBlockedItems(propertyAlias, ready, note, by);
      const notes =
        result.approved.length > 0 ? await onQaApproved(result.approved.map((item) => item.itemId)) : undefined;
      return {
        approved: result.approved,
        excluded: [...excluded, ...result.excluded],
        note,
        ...(notes ? { notes } : {}),
      };
    },
  });

  tool('gtm_reject_pending_items', {
    title: 'Rechazar pendientes',
    description:
      'Marca pendientes como rechazados, con el motivo que dio la persona. No entran en la próxima versión hasta que se corrijan. Usa itemIds con los que la persona nombró; all, solo si pidió descartar todo lo que está por publicarse.',
    input: {
      propertyAlias: aliasParam,
      note: z.string().trim().min(3).max(500),
      workspaceId: workspaceParam.optional(),
      itemIds: z.array(idParam).min(1).max(200).optional(),
      all: z.literal(true).optional().describe('Rechaza todo lo que está por publicarse.'),
    },
    access: 'local',
    destructive: true,
    run: async ({ propertyAlias, note, workspaceId, itemIds, all }, { email }) => {
      if (Boolean(itemIds) === Boolean(all))
        throw new AppError(
          'VALIDATION_ERROR',
          'Indica en itemIds los pendientes que la persona descartó, o all si pidió descartar todo lo que está por publicarse.'
        );
      const workspace = await resolveWorkspaceId(propertyAlias, workspaceId);
      const known = new Set((await listPendingItemsForWorkspace(propertyAlias, workspace)).map((item) => item.id));
      if (itemIds?.some((id) => !known.has(id)))
        throw new AppError('VALIDATION_ERROR', 'Algún pendiente ya no está en esa lista. Vuelve a consultarla.');
      const rejectedBy = await email();
      await markPendingItemsRejected({ propertyAlias, workspaceId: workspace, itemIds: itemIds ?? 'all', note });
      await recordRejection({ propertyAlias, workspaceId: workspace, rejectedBy, note });
      return {
        items: (await listPendingItemsForWorkspace(propertyAlias, workspace))
          .filter((item) => item.rejectedAt)
          .map(summary),
      };
    },
  });

  tool('gtm_quick_preview_check', {
    title: 'Revisar que compile',
    description:
      'Comprueba que el workspace compile en GTM, sin crear una versión. GTM no compila lo que no usa ningún tag con trigger: los tags HTML y las variables de JavaScript así van en notChecked (null si no se pudo leer), y su código no quedó comprobado. No reemplaza el QA.',
    input: { propertyAlias: aliasParam, workspaceId: workspaceParam },
    access: 'read',
    run: ({ propertyAlias, workspaceId }) => gtm.gtm_quick_preview_check(propertyAlias, workspaceId),
  });

  tool('gtm_bind_qa_environment', {
    title: 'Preparar la vista previa',
    description:
      'Prepara en solo lectura el environment latest, que sirve la última versión creada. gtm_run_qa ya lo hace solo: úsala únicamente para una prueba suelta con browser_run_qa_suite.',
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
    input: {
      baseUrl: siteParam,
      eventConfig: eventConfigSchema,
      interactions: z.array(interactionSchema).max(50),
      expectedEvent: z.string().max(200),
      simulate: simulateSchema,
    },
    access: 'read',
    run: async ({ baseUrl, eventConfig, interactions, expectedEvent, simulate }, context) => {
      await confirmSites(context, visitedUrls(baseUrl, interactions));
      return withCancellableBrowser('qa', context.signal, () =>
        browser.browser_preview_event_config(baseUrl, eventConfig, interactions, expectedEvent, simulate)
      );
    },
  });

  tool('browser_inventory_routes', {
    title: 'Inventariar las rutas',
    description:
      'Descubre las rutas de una propiedad registrada y qué hay para medir en cada una, en escritorio y teléfono, sin enviar ni cambiar nada. Va por partes: repite con nextOffset. Con routes mira solo esas.',
    input: {
      propertyAlias: aliasParam,
      routes: z.array(z.string().max(500)).max(150).optional(),
      offset: z.number().int().min(0).optional(),
      limit: z.number().int().min(1).max(25).optional(),
      restart: z.boolean().optional(),
    },
    access: 'read',
    run: ({ propertyAlias, ...input }, context) =>
      withCancellableBrowser('qa', context.signal, () =>
        inventoryRoutes(propertyAlias, input, { signal: context.signal, progress: context.operation.progress })
      ),
  });

  tool('browser_find_element', {
    title: 'Buscar un elemento',
    description:
      "Busca en el sitio lo que describió la persona, en palabras simples: un botón, enlace, campo, lista, casilla o formulario. mode 'single' (por defecto) busca uno; 'pattern' busca un componente repetido (todos los productos, los enlaces del pie) y devuelve un selector que los cubre a todos. Revisa section antes de darlo por bueno. Si hay varios o ninguno, no elijas: pide más detalle o muestra browser_screenshot. Si devuelve blocked, no lo reintentes en ese sitio.",
    input: {
      baseUrl: siteParam,
      description: z.string().trim().min(1).max(500),
      mode: z.enum(['single', 'pattern']).optional(),
    },
    access: 'read',
    run: async ({ baseUrl, description, mode }, context) => {
      await confirmSites(context, [baseUrl]);
      return withCancellableBrowser('qa', context.signal, () =>
        browser.browser_find_element(baseUrl, description, mode)
      );
    },
  });

  tool('browser_observe_page', {
    title: 'Mirar qué hace la página por dentro',
    description:
      'Abre el sitio y devuelve lo que no se ve en pantalla: qué guarda en localStorage, sessionStorage y cookies (nombres y forma, nunca valores; de las respuestas del servidor, solo el valor de los campos que dicen el resultado), qué pide a su servidor, qué mensajes recibe de otras ventanas o iframes, qué eventos envía a la capa de datos y qué avisos o errores aparecen. Con interactions repite acciones y dice qué cambió después: un dato que subió, una ruta nueva, un pedido, un aviso. Mientras las repite, ningún pedido que escriba (todo lo que no sea GET, HEAD u OPTIONS) llega al sitio: aparece en requests con blocked. Para ver qué pasa tras la respuesta, simúlala con simulate. Al cargar la página, el sitio envía lo que envía con cualquier visita. Úsala para elegir la señal de un evento cuando un clic no alcanza, por ejemplo para medir un resultado y no un intento. No envía datos a las plataformas.',
    input: {
      baseUrl: siteParam,
      interactions: z.array(interactionSchema).max(50).optional(),
      viewport: z.enum(['desktop', 'mobile']).optional(),
      consent: z.enum(['accept', 'reject']).optional(),
      simulate: simulateSchema,
    },
    access: 'read',
    run: async ({ baseUrl, interactions, viewport, consent, simulate }, context) => {
      await confirmSites(context, visitedUrls(baseUrl, interactions));
      return withCancellableBrowser('qa', context.signal, () =>
        observePage(baseUrl, interactions, { signal: context.signal, viewport, consent, simulate })
      );
    },
  });

  tool('browser_run_qa_suite', {
    title: 'Correr pruebas sueltas',
    description:
      'Corre pruebas contra un environment preparado con gtm_bind_qa_environment. Para probar pendientes usa gtm_run_qa, que guarda el resultado.',
    input: {
      baseUrl: siteParam,
      authorizationCode: z.string().describe('La referencia que devolvió gtm_bind_qa_environment.'),
      environmentId: idParam,
      items: z.array(qaSuiteItemSchema).min(1).max(50),
      containerConfigs: z.record(z.string(), containerQaConfigSchema).optional(),
    },
    access: 'read',
    run: async (config, context) => {
      await confirmSites(
        context,
        visitedUrls(
          config.baseUrl,
          config.items.flatMap((item) => item.interactions)
        )
      );
      const containerConfigs =
        config.containerConfigs &&
        Object.fromEntries(
          Object.entries(config.containerConfigs).map(([id, item]) => [
            id,
            { ...item, authorizationCode: revealCode(item.authorizationCode) },
          ])
        );
      const real = { ...config, authorizationCode: revealCode(config.authorizationCode), containerConfigs };
      const results = await withCancellableBrowser('qa', context.signal, () => browser.browser_run_qa_suite(real));
      return results.map(cleanResult);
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
    description:
      'Devuelve los pedidos de red de una sesión de prueba cuya dirección contiene filter. De un envío a una plataforma, la dirección y el cuerpo sin credenciales ni datos personales; de un pedido del sitio, el método, la ruta con los identificadores como :id y la forma de lo enviado, sin valores.',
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
