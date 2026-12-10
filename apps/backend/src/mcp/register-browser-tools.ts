/**
 * Registro de las herramientas browser_* de QA y descubrimiento en navegador real.
 * Se llama desde createGtmMcpServer (./server.ts), en el mismo orden de siempre.
 */
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import * as browserTools from './tools/browser.tools.js';
import {
  containerQaConfigSchema,
  eventConfigSchema,
  interactionSchema,
  qaSuiteItemSchema,
  triggerTypeSchema,
} from './schemas.js';
import { safeRun } from './safe-run.js';

export function registerBrowserTools(server: McpServer): void {
  server.registerTool(
    'browser_run_qa_suite',
    {
      description:
        'Corre un lote de pruebas de navegador real contra baseUrl, usando el environment de QA (authorizationCode/environmentId de gtm_bind_qa_environment). Cada item espera su evento de dataLayer esperado tras reproducir sus interacciones.',
      inputSchema: {
        baseUrl: z.string(),
        authorizationCode: z.string(),
        environmentId: z.string(),
        containerConfigs: z.record(z.string(), containerQaConfigSchema).optional(),
        items: z.array(qaSuiteItemSchema),
      },
    },
    (config) => safeRun('browser_run_qa_suite', () => browserTools.browser_run_qa_suite(config))
  );

  server.registerTool(
    'browser_preview_event_config',
    {
      description:
        'Preview 1 (sin tocar GTM para nada — nunca crea versión, nunca liga Environment, nunca gtm_auth/gtm_preview): valida un EventConfig contra baseUrl inyectando directo el SDK ya publicado y llamando a window.tracker.registerEvent(eventConfig), reproduce las interactions, y confirma que expectedEvent llega al dataLayer. Llámala ANTES de gtm_create_tag/gtm_register_pending_item — si passed:false, corrige el EventConfig (selector, fuente de parámetro) y reintenta aquí, nunca crees el tag en GTM con un EventConfig que no pasó esto primero.',
      inputSchema: {
        baseUrl: z.string(),
        eventConfig: eventConfigSchema,
        interactions: z.array(interactionSchema),
        expectedEvent: z.string(),
      },
    },
    ({ baseUrl, eventConfig, interactions, expectedEvent }) =>
      safeRun('browser_preview_event_config', () =>
        browserTools.browser_preview_event_config(baseUrl, eventConfig, interactions, expectedEvent)
      )
  );

  server.registerTool(
    'browser_find_element',
    {
      description:
        'Busca en baseUrl un elemento clickeable (botón o link) que coincida con description, en lenguaje simple — nunca inventes un selector CSS a mano. mode: "single" (default) busca UN elemento puntual ("el botón verde que dice Cotizar, arriba a la derecha") y devuelve exactMatch/similarMatches. mode: "pattern" busca un componente REPETIDO ("todos los productos", "todos los CTA del footer" — palabras como todos/cada/cualquier o un componente reconocible como header/footer/card/producto son la señal) y devuelve patternMatches, cada uno con un selector generalizado que cubre TODAS las instancias, instanceCount y sampleTexts para confirmar qué encontró. Cada candidato también trae section (selector + descripción de su contenedor) — revísalo siempre antes de dar el selector final por bueno. Ante ambigüedad o sin resultados en cualquier modo, no elijas ninguno solo — pide más detalle o muestra la captura de la sesión (browser_screenshot con el sessionId devuelto) para que el usuario confirme.',
      inputSchema: { baseUrl: z.string(), description: z.string(), mode: z.enum(['single', 'pattern']).optional() },
    },
    ({ baseUrl, description, mode }) =>
      safeRun('browser_find_element', () => browserTools.browser_find_element(baseUrl, description, mode))
  );

  server.registerTool(
    'browser_get_datalayer',
    {
      description: 'Devuelve el window.dataLayer capturado en la sesión de navegador de un item de QA.',
      inputSchema: { sessionId: z.string() },
    },
    ({ sessionId }) => safeRun('browser_get_datalayer', () => browserTools.browser_get_datalayer(sessionId))
  );

  server.registerTool(
    'browser_get_network_calls',
    {
      description: 'Devuelve las peticiones de red capturadas en la sesión, filtradas por substring de URL.',
      inputSchema: { sessionId: z.string(), filter: z.string() },
    },
    ({ sessionId, filter }) =>
      safeRun('browser_get_network_calls', () => browserTools.browser_get_network_calls(sessionId, filter))
  );

  server.registerTool(
    'browser_screenshot',
    {
      description: 'Toma una captura de pantalla de la sesión de navegador de un item de QA.',
      inputSchema: { sessionId: z.string() },
    },
    ({ sessionId }) => safeRun('browser_screenshot', () => browserTools.browser_screenshot(sessionId))
  );

  server.registerTool(
    'browser_request_manual_pick',
    {
      description:
        'Selección visual asistida — SOLO cuando browser_find_element o browser_preview_event_config devolvieron blocked/bloqueados en esta conversación, nunca como alternativa mientras la automatización funcione. Genera un link de un solo uso (10 min) para que el humano marque en su propio navegador lo que hay que trackear, sin CSS ni nada técnico. triggerType/purpose los decides tú según lo que el usuario ya te describió, nunca se le pregunta a la persona en el panel qué tipo de evento es. purpose: "discover" busca sección/elemento antes de crear el tag; purpose: "validate" prueba un eventConfig ya armado (eventConfig se vuelve obligatorio) en vez de que lo valide Preview 1. Muéstrale al usuario el link como un botón "Abrir selector en el sitio", nunca como texto plano ni mencionando el token. El chat se entera solo de cuándo se resolvió (polling del frontend) — no hace falta ni tiene sentido volver a llamar esta tool para consultar el estado.',
      inputSchema: {
        propertyAlias: z.string(),
        baseUrl: z.string(),
        triggerType: triggerTypeSchema,
        purpose: z.enum(['discover', 'validate']),
        eventConfig: z.record(z.string(), z.unknown()).optional(),
        // Plumbing interno — nunca lo llena el modelo, ver comentario de
        // `credentialSchema` en ./schemas.ts, mismo principio. Sobrescrito
        // siempre por restrictToolsToAccessibleProperties (ai/chat.ts).
        requestedBy: z.string().optional(),
      },
    },
    ({ propertyAlias, baseUrl, triggerType, purpose, eventConfig, requestedBy }) =>
      safeRun('browser_request_manual_pick', () =>
        browserTools.browser_request_manual_pick(
          propertyAlias,
          baseUrl,
          triggerType,
          purpose,
          eventConfig,
          requestedBy ?? ''
        )
      )
  );
}
