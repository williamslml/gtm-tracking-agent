# CLAUDE.md

Instrucciones para el agente de IA (Claude Code u otro) que construye este proyecto. Léelo completo antes de escribir código. Los demás archivos `.md` de diseño de este repo (en `docs/`) son la fuente de verdad y `ROADMAP.md` solo lista el trabajo pendiente. Este archivo dice **cómo trabajar con ellos**, no repite su contenido.

GTM Tracking Agent es una app de escritorio para Windows (Electron, backend local Fastify y frontend Next.js) que gestiona Google Tag Manager y GA4 mediante Stape. Cada espacio de equipo tiene su propio Worker y D1 de Cloudflare.

Estructura del repo: workspace npm con `apps/backend` (Fastify y servidor MCP), `apps/frontend` (Next.js), `apps/desktop` (Electron), `apps/cloudflare` (Worker y D1 de cada espacio) y `apps/directory` (directorio de cuentas), cada uno con su propio `package.json`, más `sdk/` (SDK de tracking, fuera del workspace). Ver `docs/PROJECT_STRUCTURE.md`.

## Reglas siempre activas

Lee completos estos tres archivos al empezar: son reglas obligatorias, no referencias opcionales.

@.claude/rules/security.md

@.claude/rules/context-economy.md

@.claude/rules/edicion-segura.md

## Cómo trabajar: por bloques acotados

No implementes muchas cosas en una sola sesión. `ROADMAP.md` lista el trabajo pendiente por prioridad; toma una tarea por vez. Las referencias técnicas son `docs/ARCHITECTURE.md`, `docs/API.md` y `docs/DATABASE.md`. Al empezar una tarea:

1. Relee las secciones de `ARCHITECTURE.md`, `API.md` y `DATABASE.md` relevantes a esa tarea.
2. Antes de crear una herramienta MCP nueva, confirma su firma exacta en `API.md`. No inventes nombres ni parámetros distintos a los ya definidos ahí, porque otras partes del sistema asumen esa firma exacta.
3. Al terminar, valida contra `DATABASE.md` que las tablas usadas coincidan con el esquema documentado.
4. Al cerrar una tarea, quítala de `ROADMAP.md` y documenta lo decidido en `docs/`.

## Componentes del producto (detalle en `ARCHITECTURE.md`)

- Cliente GTM autenticado, herramientas de lectura y creación, registro de propiedades y atribución de entidades.
- Servidor MCP e integración de modelos de IA mediante el Vercel AI SDK.
- QA mediante GTM Environments, interceptor de red y soporte para varios containers.
- Validador de seguridad, clasificador de fallos y bucle de reintentos (Inngest).
- Panel de aprobación, publicación real, historial y rollback.
- Notificaciones por email y catálogo de eventos.
- Monitoreo GA4 (tablero, alertas y chat de métricas), siempre como capa integrada del producto, nunca como producto o microservicio separado.

## Escritorio

Las decisiones de la app de escritorio están en `docs/ARCHITECTURE.md` 2.2 y 2.3 y en `docs/SECURITY.md` §25 a §29, y prevalecen sobre las secciones de la web cuando se contradigan. El código de la versión web sigue en el repo hasta su retiro (`ROADMAP.md`). Resumen:

- Cuentas propias, sin servicios de identidad externos. Se inicia sesión con correo y contraseña, igual para todos y desde cualquier computador. Las cuentas viven en el Worker y D1 de cada espacio (en el Cloudflare del cliente); la contraseña se transforma con Argon2id en el computador y el Worker solo guarda un HMAC con `PASSWORD_PEPPER`. Un directorio mínimo (`apps/directory`, Worker `gtm-agent-directory` en el Cloudflare del proyecto) indica en qué espacios está un correo sin guardarlo. Solo se aceptan Gmail o correos de empresa, y en producción la cuenta de Google conectada por Stape debe ser ese mismo correo. El backend local acepta un token Ed25519 de corta duración firmado por el proceso principal de Electron (`lib/desktop-token.ts`).
- GTM y GA4 se conectan mediante Stape, con **una sola cuenta de Google por persona (la de su correo)** y botón «Sincronizar». Solo en pruebas (`dev:desktop`) se admite cualquier cuenta.
- La conexión de Stape tiene permisos completos: el límite es `apps/backend/src/stape/policy.ts`. Solo las personas publican.
- Inicio de sesión: bloqueo por correo e IP con tope por correo (20 fallos, hasta 15 min como máximo), una contraseña para todos los espacios (llevarla a otro espacio exige su clave actual o un inicio de sesión de ese dispositivo hace 10 minutos o menos), aviso a la persona cuando el Propietario restablece su cuenta o la vuelve a invitar (y se cierran sus otros dispositivos), y «Mantener la sesión iniciada». Sin Firebase ni Google Cloud. Ver `SECURITY.md` §26 y `ARCHITECTURE.md` 2.3.
- El historial de chat privado se cifra de punta a punta en el equipo y se sincroniza entre los equipos de la persona (`ARCHITECTURE.md` 2.2, `SECURITY.md` §26).
- Roles de container como conjunto (constructor y distribuidor) con alcance por dominio, subdominio o rutas (gana el más específico). La persona confirma los roles y elige qué gestiona GTM Tracking Agent. Mandar el mismo evento a destinos distintos no es duplicación: solo se avisa el mismo ID de destino dos veces (`ARCHITECTURE.md` 12.5).
- El SDK va solo en constructores confirmados que admiten el estilo `sdk`. Estilos de etiquetado `sdk`, `native` o los dos, elegidos por evento y preguntados al conectar (`ARCHITECTURE.md` 7.13).
- SDK de tracking por espacio: no hay SDK central ni un Worker común del producto que lo publique. Cada espacio lo sirve desde su propio Worker (`/sdk/v1/`, `docs/ARCHITECTURE.md` 7.7), cada propiedad guarda el origen de su espacio (`gtm_properties.sdk_origin`, escrito solo con una atestación firmada por Electron) y «Actualizar SDK» despliega releases firmados (GitHub Releases del repositorio público `williamslml/gtm-tracking-agent`, llave `gtm-agent-sdk-2026-12`) solo si quien organiza lo confirma (`docs/SECURITY.md` §29). La regla del tag del SDK (único flujo sin Pendientes, QA ni Aprobación) se mantiene.
- Compatibilidad con el nombre anterior: durante una versión se acepta a propósito lo que usaba el nombre anterior del producto (enlaces `relay-app://`, `X-Relay-Proof`, tablas `relay_*`, `relay-owner-v1`, `relay-chat-key-v1`, encabezado `relay-tracking-sdk`); se quita con el Worker 8 (`ROADMAP.md`). `relay-account-v1` (derivación de la contraseña) nunca se renombra, porque cambiaría la clave de cada cuenta.
- Catálogo: estados Activo, Degradado, Fallido, Pendiente (corrección abierta) e Inactivo (sin datos), y «Revertido» para lo que sacó un rollback; acciones «Corregir» (nunca «Reparar») y «Volver a validar»; validación automática cada 1, 6, 12 o 24 h (24 por defecto) con una sola recuperación; sin tráfico real a las plataformas; una corrección se cierra solo si cambió la configuración de ese evento (`ARCHITECTURE.md` 7.14, `CONVENTIONS.md`).
- Actualización de espacios: solo el Propietario, migraciones solo aditivas, ventana de compatibilidad de una versión y por defecto se pregunta antes de actualizar (`ARCHITECTURE.md` 2.2, `SECURITY.md` §28).
- Texto visible según el glosario aprobado de `docs/CONVENTIONS.md` (rol constructor y distribuidor, Propietario e Integrante, tablero, «Knowledge» sin traducir, estados de una palabra, el mismo verbo por acción, sin voseo).

## Decisiones tomadas: no las reabras sin que se pida explícitamente

El porqué de cada una está en `ARCHITECTURE.md`.

- El mecanismo de QA usa el recurso `Environments` de la API de GTM, no la UI de Tag Assistant. **Reusa el environment estándar `latest` en solo lectura** (`environments.list` con scope `readonly`) y nunca crea ni reautoriza uno propio, porque eso exige permiso Publish en GTM y la credencial del agente está por debajo de Publish a propósito. `latest` sirve **la última versión CREADA**, no la publicada; por eso el ciclo de QA crea una versión desde el workspace del item (`gtm_create_version`) inmediatamente antes de correr el navegador. Un environment de tipo `workspace` **no** se elige por nombre: el nombre es solo una etiqueta y no indica qué workspace sirve. La garantía de que la versión servida CONTIENE la entidad del item la chequea `assertEntityPresentInVersion` (`qa/run-qa-cycle.ts`) antes de abrir el navegador; sin ese chequeo, un QA contra una versión sin el cambio daría un `dataLayer` vacío que parecería un problema del tag. Ver `ARCHITECTURE.md` 7.2 y `SECURITY.md`.
- `quick_preview()` es solo un pre-chequeo de compilación, no sirve para QA de navegador completo.
- El modelo de trabajo por defecto es un workspace acumulado, no uno efímero por tag.
- El adaptador de modelos de IA usa el Vercel AI SDK, no implementaciones manuales por proveedor.
- Sin Custom Templates de GTM (no escribimos plantillas propias), sin soporte sGTM, sin canales de notificación además de email. Ver `REQUIREMENTS.md` para el detalle de qué queda fuera y por qué. **Matiz del flujo de destinos (`ARCHITECTURE.md` 12.8 y `SECURITY.md` §24): sí usamos e instalamos las plantillas OFICIALES de la galería** (`import_from_gallery`, `acknowledgePermissions: true`) para las 9 plataformas del catálogo: GA4, Google Ads, Floodlight, Meta, TikTok, Bing/UET, Clarity, LinkedIn **y X/Twitter Ads** (plataforma de destino además de detección, con DOS plantillas oficiales del vendor: base `twitter/google-tag-manager-base-tag` y eventos `twitter/google-tag-manager-event-tag`). Solo se instalan cuando existe un consentimiento humano **registrado server-side** en `platform_consents`, creado por una acción autenticada (el alta de la conexión en el detalle de la propiedad, sección Plataformas: `POST /api/properties/:alias/platform-consents`, rol `editor` o superior), nunca por un parámetro del modelo. **Única excepción: la base de TikTok se instala con la plantilla comunitaria `luratic/TikTok`**, porque la oficial solo cubre los eventos. Va con revisión fija por `sha` y solo con el mismo consentimiento registrado, ver `SECURITY.md` §24 (c.1). No se agregan otras plantillas de terceros sin decisión explícita.
- Las alertas de monitoreo GA4 se envían por email a `property_access` viewer o superior sobre el alias, más los owners y admins de la organización dueña del alias (`gtm_properties.organization_id`), siempre con `notifyGa4Alerts` activa (activa por defecto). Esa validación vive en `ga4/alerts.ts`, nunca dentro de `notifications/service.ts`, y el template `ga4-alert-email.tsx` es SIEMPRE un mensaje breve con un enlace CTA al Monitoreo.
- RBAC granular por propiedad: roles `viewer`, `editor`, `approver` y `admin` sobre `property_access`, con enforcement en `apps/backend/src/lib/authorize.ts`. No es aprobación binaria. Ver `REQUIREMENTS.md`, «Alcance cerrado».
- El monitoreo GA4 (tablero, alertas y chat de métricas) es una **feature integrada del mismo producto**: backend único, frontend único, mismos permisos y misma base. **Nunca se extrae** a microservicio, app separada, tablero aislado ni runtime paralelo. Cualquier propuesta que lo fragmente exige decisión explícita.
- Las gráficas de la pantalla «Monitoreo» (única excepción al stack de `ui-component`, ver ese skill) son la **copia literal del AreaChart v1.0.0 de Tremor Raw** traída de GitHub de forma verificable en `components/charts/area-chart.tsx` más sus helpers (`lib/get-y-axis-domain.ts`, `lib/has-only-one-value-for-key.ts`, `hooks/use-on-window-resize.ts`, `lib/chart-colors.ts` mapeado a tokens), con estas ediciones: tokens oklch, `lucide-react` en vez de `@remixicon/react`, sin `tremor-id` y retroporte de Tailwind v4 a v3.4. Nunca se usan fuera de esa pantalla.
- **El tag y el trigger del SDK de tracking (`gtm/sdk-install-and-publish.ts`) son el ÚNICO flujo de todo el sistema que se publica sin pasar por Pendientes, QA ni Aprobación, y nunca deben aparecer en Catálogo, Monitoreo GA4, Chat, Aprobación ni Pendientes.** Se publican solos al conectar la propiedad o desde el detalle de la propiedad. Esto es seguro solo porque: (1) el contenido es fijo y nuestro, nunca generado por el modelo ni un `EventConfig` de una conversación; (2) vive en su propio **workspace aislado y exclusivo** (`getOrCreateSdkWorkspace`, nombre fijo `[Agent] Instalación del SDK`) que nada más toca, así que `isWorkspaceCleanExceptSdkInstall` (que siempre corre, nunca se omite) prácticamente nunca encuentra otro cambio sin revisar; (3) `catalog/reconcile.ts` lo excluye explícitamente por nombre (`TRACKING_SDK_TAG_NAME`) de `published_events_catalog`, así que tampoco llega a Monitoreo GA4 (su conjunto de eventos sale del catálogo) ni al vocabulario que ve el chat. La detección de «¿ya está instalado?» tolera que lo renombren o lo borren a mano en GTM (`exclusiveWorkspace: true` en `ensureTrackingSdkInstalled`): cualquier tag presente en ese workspace aislado es el del SDK, sin importar su nombre actual, porque nada más se crea ahí; si lo borran, se recrea en la próxima corrida. Si este flujo llega a disparar sobre algo con contenido variable, si se relaja la exclusividad del workspace o si deja de excluirse del catálogo, desaparece la única razón por la que esta excepción es aceptable. Cualquier cambio a este mecanismo pasa primero por el checklist de `.claude/rules/security.md`.

Si durante la implementación encuentras una razón técnica real para reconsiderar alguna de estas, dilo explícitamente y explica el hallazgo. No la cambies en silencio.

## Convenciones de nombres de herramientas MCP

Todas las herramientas de GTM llevan el prefijo `gtm_` y todas las de navegador `browser_`. Los nombres exactos están en `API.md`; no los abrevies ni los renombres al implementarlos.

## Cuándo preguntar en vez de asumir

- Si necesitas elegir entre dos librerías y `TECH_STACK.md` no lo resuelve, prioriza la que ya esté en el stack para evitar dependencias redundantes.
- Si algo en este set de documentos parece contradictorio entre archivos, señálalo en vez de elegir uno arbitrariamente.
