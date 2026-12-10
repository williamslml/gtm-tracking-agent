/**
 * "Backend falso" del modo DEMO — estado en memoria + un router que
 * responde a las mismas rutas reales que usan los hooks de `hooks/`, con
 * datos ficticios. Interceptado desde `lib/api-client.ts` cuando
 * `isDemoModeEnabled()` — ver `lib/demo-mode.ts`.
 *
 * Organización: este archivo solo arma la petición y la pasa, en orden, por
 * los manejadores de `lib/demo/` (uno por área: propiedades, aprobación,
 * monitoreo, catálogo, ajustes, organizaciones, conocimiento). El estado en
 * memoria vive en `lib/demo/store.ts`.
 *
 * Alcance deliberado (ver plan): esto reemplaza los datos de GTM
 * (propiedades, pendientes, aprobación, catálogo, historial, conexión de
 * modelo, notificaciones, accesos por propiedad, chat). La identidad/sesión
 * y la LISTA de organizaciones se dejan REALES a propósito — el modo demo
 * nunca finge quién eres (Better Auth va directo por authClient, no por este
 * router). Las lecturas de rol/cuenta de la organización que SÍ pasan por
 * HTTP se responden NEUTRAS en vez de fallar o inventar (GET
 * /organizations/my-roles → [], /organizations/active-property-counts → {}):
 * mejor un badge neutro que falsificar un rol real, porque eso habilitaría
 * acciones reales de organización dentro del sandbox — el mismo motivo por
 * el que invitar/cambiar rol de organización va por Better Auth y está
 * deshabilitado (ver members-panel.tsx).
 * Exportar catálogo SÍ se simula, pero no acá — genera el archivo en el
 * browser con las filas ya cargadas, sin pasar por este router (ver
 * lib/catalog-export.ts / catalog-panel.tsx), porque necesita un archivo
 * real para descargar, no una respuesta JSON.
 *
 * La persistencia deliberada del demo es mínima: TODO el estado se resetea
 * cuando se vuelve a activar el sandbox (resetDemoData), pero la política de
 * ubicación de tags se guarda además en localStorage para que una simple
 * recarga de página no la pierda — es la única configuración declarada por
 * el usuario en el demo (ver DEMO_TAG_PLACEMENT_STORAGE_KEY); el resto son
 * datos de ejemplo que se vuelven a sembrar solos.
 * Mismo criterio para los chats de ejemplo que el sandbox siembra en el
 * "Recientes" del sidebar: se guardan bajo su propia clave
 * (`chat-conversations-demo`, ver lib/chat-conversations.ts), aislados del
 * historial real, y se re-siembran solos cada vez que se reactiva el sandbox.
 *
 * NO-demo, decidido en la Fase 4 de la auditoría del sandbox (documentado acá
 * porque este archivo es la fuente de verdad del alcance del sandbox, aunque
 * el gate en sí vive en el componente correspondiente):
 * - **Wizard de alta de propiedades** (`components/onboarding-wizard.tsx`):
 *   deshabilitado con `isDemoMode` en vez de simulado — dispara
 *   `authClient.linkSocial()` (redirige a la pantalla real de consentimiento
 *   de Google) y las llamadas de GTM que le siguen (accounts/containers/
 *   setup) no tienen contraparte demo con sentido sin credenciales reales.
 *   Mismo criterio ya usado para "Invitar" en `members-panel.tsx`.
 * - **`auth-extra/set-password`**: no necesita gate — solo se llama desde
 *   `complete-profile-panel.tsx` (pantalla de auth/onboarding, fuera del
 *   alcance del sandbox, ver §1 de la auditoría: "no son pantallas del
 *   producto").
 * - **`auth-extra/google-account/unlink`**: no necesita gate — nunca se
 *   alcanza desde la UI porque `GET .../google-account` (ver más abajo) es
 *   neutro y siempre responde "sin vincular", así que el botón
 *   "Desvincular" de `account-panel.tsx` no llega a existir en el sandbox.
 * - **Nombre/Usuario/Correo/Contraseña de `account-panel.tsx`**:
 *   deshabilitados con `isDemoMode` en vez de simulados — van directo por
 *   Better Auth (`authClient.updateUser`/`changeEmail`/`changePassword`,
 *   nunca por este router, ver más arriba "la identidad/sesión se dejan
 *   REALES a propósito"), así que tocarlos en el sandbox cambiaría datos
 *   reales de la cuenta de sandbox. Mismo criterio ya usado para "Invitar"
 *   en `members-panel.tsx`. Encontrado al auditar la paridad del sandbox
 *   después de construir `/account` (2026-09-15): hasta entonces
 *   `auth-extra/*` solo se llamaba desde pantallas de auth fuera del
 *   producto, por eso no tenía gate — `/account` sí es una pantalla real del
 *   producto, alcanzable con el sandbox activo desde el popover de usuario.
 *
 * Simplificaciones aceptadas del contrato (Fase 6 de la auditoría del sandbox —
 * antes solo estaban como comentario suelto en el handler, sin quedar acá
 * en la cabecera):
 * - **`POST /users/:userId/chat`**: respuesta fija (canned), sin ningún
 *   modelo de IA real conectado — `toolCalls`/`toolResults` siempre vacíos.
 *   El sandbox nunca llama a Claude/Gemini/OpenAI/DeepSeek/OpenRouter.
 * - **`POST .../pending-items/run-qa`**: síncrono — aprueba en el momento
 *   (seteando `reviewedAt` y un `containerVersionId` determinístico) en vez
 *   de encolar un ciclo real de Playwright vía Inngest como hace
 *   `src/qa/run-qa-cycle.ts`. No se ve el estado intermedio `in_review`
 *   dentro de una misma corrida — la UI ya lo muestra bien para los items
 *   sembrados que sí quedan `in_review` en el seed.
 * - **`POST .../pending-items/:id/manual-preview-opened`** (QA manual): no
 *   simula nada — el link real lo arma y lo abre el propio navegador
 *   (`manual-qa-link.ts`), la ruta solo deja constancia de quién/cuándo,
 *   idéntico al backend real.
 * - **`POST .../pending-items/:id/approve-manually`**: idéntico en la
 *   validación (nota obligatoria, exige `qaStatus === 'manual_required'`, y
 *   rol approver+ chequeado server-side contra `accessGrants` — mismo
 *   criterio que `authorize()` en el backend real, no solo el gate
 *   client-side de `useMyPropertyRole`).
 *
 * Monitoreo GA4 (GAP-1): el sandbox NO simula el
 * pipeline real (recolección horaria, evaluador, baselines, alertas, emails) —
 * simula el DASHBOARD que lo consume, con un estado de salud sembrado por
 * evento (DEMO_GA4_PROPERTY_HEALTH, vocabulario del propio seed) y
 * generadores deterministas por (alias, evento, hora): una refetch de 60s del
 * dashboard repinta lo mismo, sin saltos raros. `dateHour` = `YYYYMMDDHH` en
 * tz local del navegador (simplificación declarada: producción usa
 * `ga4_property_mappings.timezone`). La respuesta de IA del widget se
 * mantiene SIEMPRE fuera del sandbox (decisión del usuario): el widget se ve,
 * permite escribir y responde local con `DEMO_MONITORING_CHAT_NOTICE`, un
 * aviso estático honesto — nunca una respuesta fabricated de modelo.
 *
 * Matriz ruta real → estado del handler demo (cierre de la auditoría —
 * para que una futura revisión no tenga que re-derivar esto leyendo los
 * manejadores de `lib/demo/`). Cuatro estados posibles:
 *   - **idéntico**: mismo contrato (shape, validaciones) que el backend real.
 *   - **simulado**: aproxima el comportamiento con una simplificación
 *     documentada (ver bloque de arriba y §6 de la auditoría del sandbox).
 *   - **neutro**: responde con el estado real de "vacío/no conectado/sin
 *     rol" en vez de fingir uno positivo (regla §8: "preferir neutro a
 *     ficticio").
 *   - **no-demo**: nunca se llama desde el sandbox (deshabilitado en la UI o
 *     fuera de alcance por diseño).
 *
 * | Dominio / pantalla | Rutas | Estado |
 * |---|---|---|
 * | Chat | `POST /users/:id/chat` | simulado (respuesta canned) |
 * | Chat → Recientes | (sin ruta — estado client-side) | sembrado (chats de ejemplo bajo `chat-conversations-demo`, aislados del historial real; ver lib/chat-conversations.ts) |
 * | Propiedades conectadas | `GET /properties[/disconnected]`, disconnect/reconnect/rename/base-url/description | idéntico (Fase 6: filtrado por `accessGrants`) |
 * | Propiedades conectadas → Verificar SDK | `GET/POST /properties/:alias/sdk-install` | simulado (estado real en memoria vía `sdkInstalledAliases`, sin Playwright/GTM real en el sandbox) |
 * | Pendientes | `.../pending-items`, `.../diff`, `.../my-role`, `.../workspaces` | idéntico (Fase 5: `my-role` deriva de `accessGrants`) |
 * | Pendientes → Run QA | `POST .../pending-items/run-qa` | simulado (síncrono) |
 * | Pendientes → QA manual | `POST .../pending-items/:id/manual-preview-opened` | idéntico (el link lo arma/abre el navegador, nunca pasa por acá) |
 * | Pendientes → Aprobación manual | `POST .../pending-items/:id/approve-manually` | idéntico (valida nota + estado + rol approver+ server-side, igual que `authorize()` en el backend real) |
 * | Aprobación | `.../versions`, `.../publish`, `.../rejections` | idéntico |
 * | Aprobación → Rollback | `POST .../rollback` | simulado (solo recuerda el último "live" previo, ver §6) |
 * | Catálogo | `GET /catalog`, `PUT .../parameters/:name` | idéntico |
 * | Catálogo → Exportar | `POST /catalog/export` | no-demo (se genera client-side, ver arriba) |
 * | Historial | `.../publish-history`, `.../publish-history/:id/deletion-request` | idéntico |
 * | Ajustes → Modelo de IA | `.../model-config` | idéntico |
 * | Ajustes → Modelo de IA → modelos disponibles | `POST /model-providers/:provider/available-models` | simulado (canned; OpenRouter espeja el fijo real 1:1, ver §6) |
 * | Ajustes → Notificaciones | `.../notification-preferences` | idéntico (Fase 5: valida email) |
 * | Ajustes → Miembros | `.../properties/:alias/access` | idéntico salvo el chequeo de membresía (simulado, ver §6) |
 * | Ajustes → Conexión Google de la organización | `GET .../google-connection`, `GET /config/auth-providers` | neutro |
 * | Ajustes → Conexión Google de la organización (resto) | `POST/DELETE .../google-connection`, `GET .../dependent-properties` | no-demo (wizard deshabilitado, Fase 4) |
 * | Ajustes → Alta de propiedades (wizard) | `/gtm-onboarding/*`, `/gtm-containers` | no-demo (Fase 4) |
 * | Mi cuenta → Cuenta de Google del login | `GET /auth-extra/google-account` | neutro |
 * | Mi cuenta → Cuenta de Google del login (desvincular) / Completar perfil → contraseña | `POST /auth-extra/google-account/unlink`, `POST /auth-extra/set-password` | no-demo (unlink nunca se alcanza porque el GET de arriba es neutro; set-password es de una pantalla de auth fuera de alcance) |
 * | Mi cuenta → Nombre/Usuario/Correo/Contraseña | (Better Auth directo: `updateUser`/`changeEmail`/`changePassword`) | no-demo (deshabilitado con `isDemoMode` en la UI, identidad real) |
 * | Ajustes → Eliminar organización | `.../deletion-status`, `.../deletion-request` | simulado (estado compartido en memoria, desconecta de verdad) |
 * | Contratos de evento | `POST/GET /event-contracts` | idéntico (Fase 5: valida itemId) |
 * | Tag placement policy | `.../tag-placement-policy` | idéntico |
 * | Knowledge | `.../knowledge[/events|parameters][/:id][/parameters/:parameterId]` | idéntico (topes 55/32, nombre duplicado case-insensitive, protección de parámetro = obligatorio en ≥1 evento 'ecommerce' — igual que `gtm/knowledge.ts`; la muestra del seed acá es chica, ver `INITIAL_STATE` más abajo) |
 * | Plataformas de destino | `.../platform-consents[/:id]`, `.../platform-status`, `.../platform-suggestions` | simulado (en memoria, sin sugerencias) |
 * | Folder sync | `.../folder-sync[/adopt]` | simulado (`removedCount` siempre 0, sin borrados reales que limpiar) |
 * | Monitoreo GA4 | `GET /ga4/health`, `.../ga4/health`, `.../ga4/health/trend`, `.../ga4/metrics`, `.../ga4/segments` | simulado (estado sembrado por evento, GAP-1 del plan) |
 * | Monitoreo GA4 → widget | `POST /users/:id/chat` (context monitoring) | no-demo (nunca se llama al router: el widget en sandbox responde local con `DEMO_MONITORING_CHAT_NOTICE`, sin IA — ver cabecera) |
 * | Monitoreo GA4 → vínculo | `.../ga4/discovery`, `.../ga4/mapping`, `.../mapping/revalidate` | no-demo (el vínculo solo existe en Ajustes del escritorio, con la cuenta real) |
 * | element-picks (chat) | `GET /element-picks/:id` | no-demo (el chat demo no emite `toolCalls`, nunca crea picks) |
 * | Catálogo → GET por alias | `GET /properties/:alias/catalog` | no-demo (el frontend usa `GET /catalog?propertyAlias=`) |
 * | Identidad/sesión, lista de organizaciones | — | fuera de este router, siempre reales (Better Auth vía `authClient`) |
 */
import { resetDemoStore } from './demo/store';
import { type DemoRequest, UNHANDLED } from './demo/request';
import { DEMO_TAG_PLACEMENT_STORAGE_KEY } from './demo/tag-placement';
import { segments } from './demo/helpers';
import { handlePropertyList, handlePropertyLifecycle, handlePropertyAccess } from './demo/properties';
import { handlePropertyApproval, handleEventContracts, handleQaResult } from './demo/approval';
import { handlePropertyGa4, handleGa4Overview } from './demo/monitoring';
import { handleCatalog } from './demo/catalog';
import { handleUserSettings, handleModelProviders } from './demo/settings';
import { handleOrganizations } from './demo/organizations';
import { handleKnowledge } from './demo/knowledge';
export { DEMO_MONITORING_CHAT_NOTICE } from './demo/ga4-data';
export { DEMO_TAG_PLACEMENT_STORAGE_KEY } from './demo/tag-placement';

/** Reinicia el estado a los valores semilla — se llama cada vez que se ACTIVA el modo demo (ver hooks/use-demo-mode.ts), nunca al desactivarlo. */
export function resetDemoData(): void {
  resetDemoStore();
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.removeItem(DEMO_TAG_PLACEMENT_STORAGE_KEY);
    } catch {
      // localStorage puede fallar — el reset de la política queda sin efecto y nada más.
    }
  }
}

/** Manejadores en el orden en que se evalúan: el primero que reconoce la ruta responde. */
const DEMO_HANDLERS: Array<(request: DemoRequest) => unknown> = [
  handlePropertyList,
  handlePropertyLifecycle,
  handlePropertyGa4,
  handlePropertyApproval,
  handlePropertyAccess,
  handleEventContracts,
  handleQaResult,
  handleGa4Overview,
  handleCatalog,
  handleUserSettings,
  handleOrganizations,
  handleKnowledge,
  handleModelProviders,
];

/** Único punto de entrada — llamado desde lib/api-client.ts cuando el modo demo está activo. Nunca deja pasar nada al backend real: si no hay handler para la ruta, tira un error controlado (con `console.warn` para detectarlo durante la prueba) en vez de caer a `fetch`. */
export async function resolveDemoRequest(method: string, fullPath: string, bodyText?: string): Promise<unknown> {
  const [pathname, queryString] = fullPath.split('?');
  const query = new URLSearchParams(queryString ?? '');
  const body = bodyText ? (JSON.parse(bodyText) as Record<string, unknown>) : undefined;
  const seg = segments(pathname);

  const request: DemoRequest = { method, pathname, query, body, seg };
  for (const handler of DEMO_HANDLERS) {
    const result = handler(request);
    if (result !== UNHANDLED) return result;
  }

  console.warn(`[sandbox] ruta sin simular, no se llama al backend real: ${method} ${fullPath}`);
  throw new Error(`No disponible en el modo demo: ${method} ${pathname}`);
}
