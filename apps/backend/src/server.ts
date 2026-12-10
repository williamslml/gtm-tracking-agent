/**
 * Backend Orchestrator (Fastify) — ver ARCHITECTURE.md. Primer uso real de
 * Fastify en el proyecto: hasta Fase 4 todo pasaba por el servidor MCP
 * (stdio, hablado por el modelo de IA); el panel de aprobación es la
 * primera pieza que necesita un endpoint HTTP real, disparado por un clic
 * humano desde `ui/`, no por una tool call del modelo.
 *
 * Separado de src/mcp/server.ts a propósito: son dos superficies de acceso
 * distintas (HTTP para humanos vía UI, stdio/MCP para el modelo de IA) que
 * nunca deben mezclarse — ver CLAUDE.md, regla no negociable.
 */
import { fileURLToPath } from 'node:url';
import Fastify from 'fastify';
import { ZodError } from 'zod';
import { registerProcessShutdown } from './lib/graceful-shutdown.js';
import { registerApprovalRoutes } from './approval/routes.js';
import { registerRollbackRoutes } from './rollback/routes.js';
import { registerCatalogRoutes } from './catalog/routes.js';
import { registerCatalogValidationRoutes } from './catalog/validation/routes.js';
import { resetQueuedMarks } from './catalog/validation/service.js';
import { registerNotificationRoutes } from './notifications/routes.js';
import { registerChatRoutes } from './ai/routes.js';
import { registerModelConfigRoutes } from './ai/model-config-routes.js';
import { registerPropertyRoutes } from './gtm/routes.js';
import { registerContainerRoutes } from './gtm/container-routes.js';
import { registerOnboardingRoutes } from './gtm/onboarding-routes.js';
import { registerFolderSyncRoutes } from './gtm/folder-sync-routes.js';
import { registerOrganizationGoogleConnectionRoutes } from './gtm/organization-google-connection-routes.js';
import { registerEventContractRoutes } from './gtm/event-contracts-routes.js';
import { registerTagPlacementRoutes } from './gtm/tag-placement-routes.js';
import { registerContainerRoleRoutes } from './gtm/container-role-routes.js';
import { registerPlatformConsentRoutes } from './gtm/platform-consent-routes.js';
import { registerPlatformStatusRoutes } from './gtm/platform-status-routes.js';
import { registerSdkSpaceRoutes } from './gtm/sdk-space-routes.js';
import { registerKnowledgeRoutes } from './gtm/knowledge-routes.js';
import { registerGa4Routes } from './ga4/routes.js';
import { registerPendingItemsRoutes } from './qa/routes.js';
import { registerInngestRoute } from './qa/inngest-route.js';
import { registerPropertyAccessRoutes } from './access/routes.js';
import { registerBetterAuthRoutes } from './auth/routes.js';
import { registerPublicConfigRoutes } from './auth/public-config-routes.js';
import { registerSetPasswordRoutes } from './auth/set-password-routes.js';
import { registerOrganizationRolesRoutes } from './auth/organization-roles-routes.js';
import { registerOrganizationDeletionRoutes } from './auth/organization-deletion-routes.js';
import { registerGoogleAccountRoutes } from './auth/google-account-routes.js';
import { requireSession } from './lib/session-auth.js';
import { foreignRequestReason, isDesktopAuthEnabled, listUserOrganizations } from './lib/desktop-auth.js';
import { childLogger } from './lib/logger.js';
import { AppError } from './lib/errors.js';
import { httpStatusForAppError } from './lib/http-error-status.js';
import { registerElementPickRoutes, ELEMENT_PICK_SUBMIT_PATTERN } from './browser/element-pick-routes.js';
import { registerGoogleRoutes } from './stape/routes.js';
import { registerChatGptRoutes } from './ai/chatgpt-routes.js';
import { desktopJobs } from './jobs/desktop-jobs.js';
import { STAPE_CALLBACK_PATH } from './stape/redirect.js';
import { registerQaLinkRoutes, QA_LINK_VERIFY_PATTERN } from './browser/qa-link-routes.js';

const log = childLogger('server');

/** Mensajes por defecto de zod, en inglés y con nombres de campo: no se muestran. */
const ZOD_DEFAULT_MESSAGE = /^(Required|Expected |Invalid|Unrecognized|String must|Number must|Array must|Set must|Date must|BigInt must)/;

/**
 * El texto propio de una regla (ej. "La descripción no puede quedar vacía") se
 * muestra tal cual. Antes salía el JSON crudo de zod.
 */
export function zodErrorMessage(error: ZodError): string {
  const message = error.issues[0]?.message;
  return message && !ZOD_DEFAULT_MESSAGE.test(message) ? message : 'Los datos enviados no son válidos.';
}

export function buildServer() {
  // logger propio (pino vía childLogger), no el logger interno de Fastify —
  // evita el genérico de tipo que Fastify infiere de loggerInstance, que
  // rompe la firma de FastifyInstance en los módulos de rutas.
  const app = Fastify({ logger: false });

  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof ZodError) {
      reply.status(400).send({ error: 'VALIDATION_ERROR', message: zodErrorMessage(error) });
      return;
    }
    if (error instanceof AppError) {
      const status = httpStatusForAppError(error.code);
      // Un 502 es un fallo real de integración (GTM/Resend/etc.), no un error
      // de uso del usuario — se loguea con la causa completa para poder
      // debuggearlo sin depender de que alguien copie el mensaje del toast.
      if (status === 502) {
        log.error({ err: error.cause ?? error, code: error.code }, error.message);
      }
      reply.status(status).send({ error: error.code, message: error.message });
      return;
    }
    log.error({ err: error }, 'error no manejado en el backend HTTP');
    reply.status(500).send({ error: 'INTERNAL_ERROR', message: 'Error interno' });
  });

  // App de escritorio (lib/desktop-auth.ts): solo este equipo, y sin el inicio
  // de sesión web (sus cookies no valen en este modo). Sin la variable, no hace
  // nada.
  app.addHook('onRequest', async (request, reply) => {
    if (!isDesktopAuthEnabled()) return;
    const reason = foreignRequestReason(request);
    if (reason) {
      return reply.status(403).send({ error: reason, message: 'Solicitud de un origen no permitido' });
    }
    if (request.url.split('?')[0]!.startsWith('/api/auth/')) {
      throw new AppError('UNAUTHORIZED', 'El inicio de sesión web está desactivado en la app de escritorio. Inicia sesión desde la app.');
    }
  });

  // Better Auth se monta antes del gate de sesión: sus propias rutas
  // (/api/auth/sign-in, /api/auth/callback, etc.) tienen que ser accesibles
  // sin sesión todavía — son las que la crean. Ver src/auth/routes.ts.
  registerBetterAuthRoutes(app);
  registerPublicConfigRoutes(app);

  // Gate de sesión real (ver src/lib/session-auth.ts) — todo lo bajo /api/*
  // la requiere, excepto /api/auth/* (Better Auth ya la maneja arriba) y
  // /api/config/auth-providers (pre-login, ver login-panel.tsx). /exports/*
  // queda fuera de este hook a propósito (no vive bajo /api/*, así ui/ no
  // reescribe la URL de `fileUrl`), pero SÍ exige sesión — la verifica ella
  // misma dentro del handler (ver src/catalog/routes.ts, gap real de
  // auditoría de seguridad cerrado ahí).
  app.addHook('onRequest', async (request) => {
    const path = request.url.split('?')[0];
    // POST /api/element-picks/:id (selección visual asistida, ver
    // browser/element-pick-routes.ts) es deliberadamente sin sesión — el
    // token de un solo uso es la única autorización, mismo criterio que un
    // link de recuperación de contraseña. Nunca la llama un navegador
    // directo (este backend es "solo-servidor", ver ENVIRONMENT.md): la
    // llama server-to-server la ruta pública del frontend
    // (app/api/element-picks/[id]/route.ts), que reenvía sin cookie a
    // propósito. GET sobre la misma ruta (el polling del propio frontend)
    // SÍ exige sesión — no entra en esta excepción.
    const isElementPickSubmit = request.method === 'POST' && ELEMENT_PICK_SUBMIT_PATTERN.test(path);
    // POST /api/qa-links/verify (browser/qa-link-routes.ts) sigue el mismo
    // criterio: la llama `tracker-qa.js` desde el sitio de un cliente para
    // validar la firma del payload ANTES de registrar nada. Sin sesión a
    // propósito — no hay identidad del lado del sitio ajeno, y lo único que
    // devuelve es si la firma (que solo puede haber generado este backend con
    // QA_LINK_SECRET) es válida. La creación del link sí exige sesión.
    const isQaLinkVerify = request.method === 'POST' && QA_LINK_VERIFY_PATTERN.test(path);
    // Retorno de la autorización de Google (stape/routes.ts): llega desde el
    // navegador del sistema, sin sesión. Su `state` aleatorio, de un solo uso y
    // con vencimiento, identifica a la persona que la inició.
    const isGoogleCallback = request.method === 'GET' && path === STAPE_CALLBACK_PATH;
    if (
      path.startsWith('/api/') &&
      !path.startsWith('/api/auth/') &&
      path !== '/api/config/auth-providers' &&
      !isElementPickSubmit &&
      !isQaLinkVerify &&
      !isGoogleCallback
    ) {
      await requireSession(request);
    }
  });

  // La interfaz de escritorio no puede preguntarle a Better Auth quién es ni
  // en qué organizaciones está: lo responde esto (pasa por el gate de arriba).
  if (isDesktopAuthEnabled()) {
    app.get('/api/desktop/session', async (request) => {
      const session = await requireSession(request);
      return { ...session, organizations: await listUserOrganizations(session.userId) };
    });
  }

  registerApprovalRoutes(app);
  registerRollbackRoutes(app);
  registerCatalogRoutes(app);
  registerCatalogValidationRoutes(app);
  registerNotificationRoutes(app);
  registerChatRoutes(app);
  registerModelConfigRoutes(app);
  registerPropertyRoutes(app);
  registerContainerRoutes(app);
  registerOnboardingRoutes(app);
  registerFolderSyncRoutes(app);
  registerOrganizationGoogleConnectionRoutes(app);
  registerEventContractRoutes(app);
  registerTagPlacementRoutes(app);
  registerContainerRoleRoutes(app);
  registerPlatformConsentRoutes(app);
  registerPlatformStatusRoutes(app);
  registerSdkSpaceRoutes(app);
  registerKnowledgeRoutes(app);
  registerGa4Routes(app);
  registerPendingItemsRoutes(app);
  registerElementPickRoutes(app);
  registerQaLinkRoutes(app);
  registerPropertyAccessRoutes(app);
  registerSetPasswordRoutes(app);
  registerOrganizationRolesRoutes(app);
  registerOrganizationDeletionRoutes(app);
  registerGoogleAccountRoutes(app);
  registerGoogleRoutes(app);
  // La suscripción de ChatGPT solo puede usarse desde el equipo de cada persona.
  if (isDesktopAuthEnabled()) registerChatGptRoutes(app);
  // Fuera del gate de sesión a propósito — no vive bajo /api/*, ver
  // src/qa/inngest-route.ts.
  registerInngestRoute(app);

  return app;
}

/** En la app de escritorio se escucha solo en este equipo, diga lo que diga `HOST`. */
export function resolveListenHost(): string {
  return isDesktopAuthEnabled() ? '127.0.0.1' : (process.env.HOST ?? '127.0.0.1');
}

export async function startServer(): Promise<void> {
  const app = buildServer();
  const port = Number(process.env.PORT ?? 3000);
  const host = resolveListenHost();
  await app.listen({ port, host });
  // Recién acá (punto de entrada real, no buildServer()): los tests construyen
  // varios servidores sobre la misma DB y no deben apagarla entre casos.
  registerProcessShutdown(app);
  // La cola de validación del Catálogo vive en memoria: al arrancar no puede
  // quedar ningún evento marcado «en cola» de una ejecución anterior.
  await resetQueuedMarks().catch((error: unknown) => log.error({ err: error }, 'no se pudieron limpiar las marcas de validación'));
  // Sin Inngest en el equipo de la persona, las tareas las programa el propio backend.
  if (isDesktopAuthEnabled()) desktopJobs().start();
  log.info({ host, port }, 'backend Fastify escuchando');
}

// Permite correr este archivo directamente (`npm run dev`/`dev:backend`, ver
// DEVELOPMENT.md) sin arrancar el servidor cuando otro módulo solo importa
// buildServer (por ejemplo, los tests vía app.inject()) — mismo patrón que
// src/mcp/server.ts.
const isMainModule = process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1];
if (isMainModule) {
  startServer().catch((error: unknown) => {
    log.error({ err: error }, 'no se pudo iniciar el backend');
    process.exitCode = 1;
  });
}
