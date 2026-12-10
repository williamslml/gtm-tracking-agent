/**
 * Registro de las herramientas gtm_* de plantillas, plataformas, SDK, environment de QA y pendientes.
 * Se llama desde createGtmMcpServer (./server.ts), en el mismo orden de siempre.
 */
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import * as gtmTools from './tools/gtm.tools.js';
import { credentialSchema, entityRefSchema, qaSpecSchema } from './schemas.js';
import { safeRun } from './safe-run.js';

export function registerGtmSetupTools(server: McpServer): void {
  server.registerTool(
    'gtm_list_templates',
    {
      description:
        'Lista las plantillas oficiales de GTM (galería) instaladas en el workspace, con su templateId, su origen (galleryOwner/galleryRepository) y la revisión instalada (gallerySha). Solo lectura. Se usa para saber si la plantilla de una plataforma (Meta, TikTok, Bing/UET, Clarity) ya está instalada antes de crear su tag — el tag de una plataforma de galería lleva el type de esa plantilla.',
      inputSchema: { propertyAlias: z.string(), workspaceId: z.string(), credential: credentialSchema },
    },
    ({ propertyAlias, workspaceId, credential }) =>
      safeRun('gtm_list_templates', () => gtmTools.gtm_list_templates(propertyAlias, workspaceId, credential))
  );

  server.registerTool(
    'gtm_ensure_template_installed',
    {
      description:
        'Instala (si falta) la plantilla OFICIAL de la galería de una plataforma (Meta, TikTok, Bing/UET, Clarity) y la registra como gestionada por el agente (la carpeta del agente es la que marca la pertenencia, no el nombre). Idempotente: si ya está instalada no toca la galería. Exige consentimiento registrado de esa plataforma para esa propiedad (se registra cuando el usuario la elige en el formulario del chat) — sin consentimiento falla cerrado, porque importar una plantilla mete código de terceros en el contenedor. owner/repository nunca se adivinan: vienen de la galería oficial de esa plataforma.',
      inputSchema: {
        propertyAlias: z.string(),
        workspaceId: z.string(),
        platform: z
          .string()
          .describe("ID de la plataforma del catálogo: ga4, google_ads, floodlight, meta, tiktok, bing o clarity."),
        galleryOwner: z
          .string()
          .optional()
          .describe(
            'Owner de la plantilla en la galería oficial (nunca inventado). Si se omite, se usa el guardado con el consentimiento (la primera instalación lo deja registrado).'
          ),
        galleryRepository: z
          .string()
          .optional()
          .describe(
            'Repository de la plantilla en la galería oficial (nunca inventado). Si se omite, se usa el guardado con el consentimiento.'
          ),
        gallerySha: z.string().optional().describe('Revisión exacta; si se omite se instala la última.'),
        credential: credentialSchema,
      },
    },
    ({ propertyAlias, workspaceId, platform, galleryOwner, galleryRepository, gallerySha, credential }) =>
      safeRun('gtm_ensure_template_installed', () =>
        gtmTools.gtm_ensure_template_installed(
          propertyAlias,
          workspaceId,
          platform,
          galleryOwner,
          galleryRepository,
          gallerySha,
          credential
        )
      )
  );

  server.registerTool(
    'gtm_get_platform_status',
    {
      description:
        'Estado por plataforma de destino en una propiedad (sólo lectura): consentimiento registrado, plantilla oficial de la galería instalada y etiqueta base creada/publicada. Estados: no-consent (falta el consentimiento humano de una plataforma de terceros), template-missing (hay consentimiento pero falta instalar la plantilla), not-installed (no hay base), installed-not-published (la base existe en el workspace pero no está publicada) e installed (publicada y activa en el sitio).',
      inputSchema: { propertyAlias: z.string(), workspaceId: z.string(), credential: credentialSchema },
    },
    ({ propertyAlias, workspaceId, credential }) =>
      safeRun('gtm_get_platform_status', () => gtmTools.gtm_get_platform_status(propertyAlias, workspaceId, credential))
  );

  server.registerTool(
    'gtm_get_template',
    {
      description:
        'Detalle de una plantilla instalada en el workspace (sólo lectura): nombre, origen en la galería (galleryOwner/galleryRepository/gallerySha) y los NOMBRES de sus campos declarados (extraídos de su templateData), que son los que hay que completar al crear un tag de esa plantilla. Úsalo antes de crear un tag de Meta/TikTok/Bing/Clarity: los campos de una plantilla nunca se inventan.',
      inputSchema: {
        propertyAlias: z.string(),
        workspaceId: z.string(),
        templateId: z.string(),
        credential: credentialSchema,
      },
    },
    ({ propertyAlias, workspaceId, templateId, credential }) =>
      safeRun('gtm_get_template', () =>
        gtmTools.gtm_get_template(propertyAlias, workspaceId, templateId, credential)
      )
  );

  server.registerTool(
    'gtm_ensure_tracking_sdk_installed',
    {
      description:
        'Instala (si no existe ya) el tag único que carga el SDK de tracking compartido (window.tracker), disparado por el trigger "Initialization - All Pages" (lo crea si el container todavía no lo tiene). Idempotente — llamarla de más nunca duplica el tag ni el trigger. Llámala antes del primer tag de tracking en una propiedad. El SDK va solo en contenedores con rol constructor confirmado que admiten el estilo sdk: si devuelve installed false con reason "not-needed-hub", "not-managed", "role-not-confirmed" o "not-needed" (solo etiquetas nativas), no toca nada y trae un mensaje; no la reintentes para esa propiedad y sigue sus indicaciones.',
      inputSchema: { propertyAlias: z.string(), workspaceId: z.string(), credential: credentialSchema },
    },
    ({ propertyAlias, workspaceId, credential }) =>
      safeRun('gtm_ensure_tracking_sdk_installed', () =>
        gtmTools.gtm_ensure_tracking_sdk_installed(propertyAlias, workspaceId, credential)
      )
  );

  server.registerTool(
    'gtm_quick_preview_check',
    {
      description:
        'Pre-chequeo gratuito de compilación del workspace, sin crear una versión real ni consumirlo. Úsalo antes de gastar una versión de QA.',
      inputSchema: { propertyAlias: z.string(), workspaceId: z.string(), credential: credentialSchema },
    },
    ({ propertyAlias, workspaceId, credential }) =>
      safeRun('gtm_quick_preview_check', () => gtmTools.gtm_quick_preview_check(propertyAlias, workspaceId, credential))
  );

  server.registerTool(
    'gtm_bind_qa_environment',
    {
      description:
        'Liga el environment de QA de navegador, en solo-lectura: reusa el environment estándar "latest" del contenedor, que sirve la última versión CREADA — la que el ciclo de QA acaba de crear con gtm_create_version. Nunca crea ni reautoriza un environment: eso exige permiso Publish, que la credencial del agente no tiene a propósito.',
      inputSchema: { propertyAlias: z.string(), containerVersionId: z.string(), credential: credentialSchema },
    },
    ({ propertyAlias, containerVersionId, credential }) =>
      safeRun('gtm_bind_qa_environment', () =>
        gtmTools.gtm_bind_qa_environment(propertyAlias, containerVersionId, credential)
      )
  );

  server.registerTool(
    'gtm_register_pending_item',
    {
      description:
        'Último paso del Builder: registra el tag recién creado/modificado como pendiente, con su especificación de interacciones y evento esperado (pending_items). No ejecuta el QA — el QA es la corrida posterior que un humano dispara desde el panel Pendientes; esta tool solo deja el item anotado para que esa corrida valide después que el tag se activa en el navegador y el evento llega al dataLayer. `parameterDescriptions` (opcional, clave = nombre del parámetro del tag) es la oportunidad de describir en criollo qué representa cada parámetro para este evento puntual (ej. {"currency": "Moneda de la compra."}) — el ciclo de QA nunca vuelve a pasar por un modelo de IA, así que este es el único momento para completarlo. Úsala SOLO al crear/modificar un tag con cambios reales de configuración (parámetros, tipo, firingTriggerId). NUNCA para rename puros (solo cambió name), pausar/despausar, eliminar entidades, ni editar/eliminar un trigger o variable por su cuenta — eso va directo a Aprobación sin QA. `discoverySessionId`/`discoveryPickId` (opcionales): si encontraste el elemento con browser_find_element o browser_request_manual_pick, pasa el `sessionId`/`pickId` que te devolvió esa tool — el pending item queda con una foto de evidencia de ese momento, sin costo de contexto para ti.',
      inputSchema: {
        propertyAlias: z.string(),
        workspaceId: z.string(),
        entity: entityRefSchema,
        qaSpec: qaSpecSchema,
        parameterDescriptions: z.record(z.string(), z.string()).optional(),
        discoverySessionId: z.string().optional(),
        discoveryPickId: z.string().optional(),
      },
    },
    ({ propertyAlias, workspaceId, entity, qaSpec, parameterDescriptions, discoverySessionId, discoveryPickId }) =>
      safeRun('gtm_register_pending_item', async () => {
        await gtmTools.gtm_register_pending_item(
          propertyAlias,
          workspaceId,
          entity,
          qaSpec,
          parameterDescriptions,
          discoverySessionId,
          discoveryPickId
        );
        return { registered: true };
      })
  );

  server.registerTool(
    'gtm_validate_custom_html',
    {
      description:
        'Valida sintaxis y patrones peligrosos (eval, document.write, innerHTML=, new Function) en un Custom HTML antes de crearlo/actualizarlo. Primera línea de defensa, no reemplaza la revisión humana.',
      inputSchema: { html: z.string() },
    },
    ({ html }) => safeRun('gtm_validate_custom_html', () => gtmTools.gtm_validate_custom_html(html))
  );
}
