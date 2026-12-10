# CONVENTIONS.md

Convenciones de nombres y de texto transversales al proyecto, además de las que fijan `API.md` (prefijos `gtm_` y `browser_` de las herramientas MCP) y `DATABASE.md` (nombres de tablas).

## Lo que está en otros archivos (no se repite aquí)

- Nombres de herramientas MCP: `API.md`.
- Nombres de tablas y columnas: `DATABASE.md`.
- Nomenclatura de entidades dentro de GTM (`[Agent] GA4 - nombre_evento`, carpeta con el nombre de `APP_NAME`, `AGENT_FOLDER_NAME` en `gtm/attribution.ts`): `ARCHITECTURE.md` y `REQUIREMENTS.md`.
- Nombres de versiones de GTM (`agent-qa-{timestamp}`, `agent-published-{fecha}-{resumen}`): `ARCHITECTURE.md`.
- Nombres de archivo, función y tipo (camelCase, PascalCase, snake_case, kebab-case) y orden de imports: `CODING_STYLE.md`.

## Regla no negociable: el nombre del producto nunca va hardcodeado

El proyecto se llama **GTM Tracking Agent**, pero ese nombre no aparece como literal en el código: ni en componentes de UI, ni en plantillas de correo, ni en logs, ni en configuración.

- Toda referencia visible al nombre del producto se lee de una única constante, `APP_NAME`, exportada desde `apps/backend/src/config/app.ts`: `export const APP_NAME = process.env.APP_NAME ?? 'GTM Tracking Agent';`.
- `apps/frontend/` no comparte módulos con el backend y define su propia constante en `apps/frontend/lib/app-name.ts`, leyendo `NEXT_PUBLIC_APP_NAME` (las únicas variables que Next.js expone al cliente) con el mismo valor por defecto.
- **Por qué:** si el nombre cambia, el cambio se hace en un solo lugar (la variable o su valor por defecto), no con una búsqueda y reemplazo por todo el código.
- No aplica a identificadores técnicos internos que nunca ve una persona (el nombre del paquete npm, nombres de archivo como `data.sqlite`).
- **`APP_NAME` no se concatena para formar identificadores técnicos** (el nombre con el que el servidor MCP se presenta a un cliente, el `id` de un cliente de colas). Un identificador derivado de la marca (`` `${APP_NAME}-mcp-server` ``) sigue siendo una marca hardcodeada: esas piezas se nombran por lo que hacen (`'gtm-mcp-server'`, `'gtm-qa'`). `APP_NAME` se usa solo donde el objetivo es mostrar el nombre a una persona.

## Regla no negociable: ningún nombre lleva marca, proveedor ni proyecto (con excepciones angostas)

Aplica a nombres de clase, función, variable, tipo, tabla, ID generado, variable CSS y variable de entorno. **No** aplica a comentarios, documentación, `package.json` ni al archivo de implementación concreta de un proveedor. El nombre describe **qué hace** la pieza para el producto, nunca con qué está construida, cómo se llama el proyecto o qué la inspiró visualmente. Tampoco valen nombres vacíos (`Provider1`, `ServiceX`).

- **Modelos de IA (Claude, Gemini, OpenAI, DeepSeek)**: una sola pieza (`getModel()` en `apps/backend/src/ai/adapter.ts`), no una clase por proveedor. El proveedor se resuelve en runtime como configuración. Un `if` o `switch` que compare el proveedor fuera de `ai/adapter.ts` indica que un detalle de proveedor se filtró donde no debía.
- **Proveedor de correo**: `apps/backend/src/notifications/service.ts` expone una interfaz genérica (`sendApprovalReadyEmail`, `sendRollbackEmail`, etc.); solo el archivo de implementación concreta importa el SDK del proveedor. Cambiar de proveedor queda contenido en ese archivo.
- **Nombre del proyecto**: ver la regla anterior. «GTM Tracking Agent» solo existe en el código como valor de `APP_NAME`.
- **Prefijo técnico `gtm-agent`**: es la excepción a la regla del proyecto. Lo llevan los identificadores que necesitan un espacio de nombres propio fuera del código: variables de entorno (`GTM_AGENT_*`), tablas de D1 (`gtm_agent_*`), encabezados y tipos de token (`x-gtm-agent-*`, `gtm-agent-*+jwt`), la ruta pública del Worker (`/gtm-agent-space`) y los recursos de Cloudflare (`gtm-agent-*`). Nunca aparece en texto visible ni en `className`, `id` o `aria-label`. Los identificadores `relay*` que quedan en el código existen solo por compatibilidad con espacios ya creados (`ARCHITECTURE.md` 2.2).
- **CSS y HTML visible** (`className`, `id`, `data-*`, `aria-label`, variables CSS `--nombre`): la regla es más estricta aquí porque cualquiera lo inspecciona desde el navegador, sin acceso al repo. Se nombra por rol (`--color-accent`, `id="sidebar"`, `ThemeVariant.Light`), nunca por una marca (de IA, de infraestructura o del proyecto) ni por la inspiración visual del diseño (esa nota vive en `TECH_STACK.md`, sección 3.4). Ver el checklist del skill `ui-component`.
- **«gtm» es una excepción angosta**: vale solo cuando la pieza representa 1:1 una entidad u operación real de la API de GTM (`gtm_create_tag`, `GtmClient`, `Tag`, `Trigger`, `data-tag-id`). No vale como prefijo genérico de UI (`GtmSidebar`, `.gtm-button`, `id="gtm-header"`): un componente visual se nombra por su rol (`AppHeader`, `Sidebar`) aunque muestre datos de GTM.

**Fuera de esta regla**: la infraestructura de servidor puede y debe llamarse como lo que es dentro del backend, donde nunca llega al HTML (Fastify, Drizzle, Playwright, Next.js, Stape, Wrangler: `FastifyServer`, `DrizzleClient`, `PlaywrightRunner`).

**Excepción aceptada, `lucide-react`**: cada ícono estampa las clases `lucide` y `lucide-{nombre}` en el `className` del SVG de forma incondicional (`Icon.mjs`: `className: mergeClasses("lucide", ...)`), sin un prop para desactivarlo. Es un set de íconos abierto (licencia ISC), no una marca competidora ni un proveedor, así que esas clases se aceptan en el HTML. Si alguna vez hiciera falta evitarlas, la vía es renderizar el `iconNode` de cada ícono con un componente propio.

**Dónde sí se nombra la marca real**: en el archivo de implementación concreta que importa el SDK, en `package.json`, en la documentación técnica (`TECH_STACK.md`, `ARCHITECTURE.md`) y en variables de entorno que son credenciales de ese proveedor (`RESEND_API_KEY`).

## Texto visible: glosario y patrones

Todo texto nuevo o editado sigue estas tablas. Si un concepto no está aquí, se agrega a la tabla antes de usarlo.

Aplica a todo texto que lee una persona: pantallas, badges, botones, toasts, diálogos, `aria-label`, placeholders, mensajes de `AppError`, `reason` de QA, correos y los prompts del chat (el modelo imita su vocabulario). Idioma: español latinoamericano neutro, tú y nunca vos, sin guion ni raya uniendo dos ideas, sin «exitoso» ni «correctamente» (detalle en el skill `ui-component`, «Idioma y copy»). La regla es **una palabra por concepto, un estado por situación y un verbo por acción**.

### 1. Términos (uno por concepto)

| Término | Qué significa | Dónde se usa | No usar |
|---|---|---|---|
| **propiedad** | Un contenedor de GTM agregado a la app | Toda la app, chat, correos | container; «contenedor» para algo ya agregado |
| **contenedor** | El contenedor tal como existe en GTM, antes de agregarlo | Listas para elegir o crear uno en GTM | propiedad (en ese momento) |
| **propiedad de GA4** | La propiedad de Google Analytics vinculada (siempre calificada) | Monitoreo, conexión GA4 | propiedad de Analytics, mapeo GA4 |
| **GTM** / **GA4** | Los servicios de Google | Toda la app | Tag Manager, Analytics sueltos |
| **espacio** | Lugar compartido de un grupo en la app de escritorio | Escritorio | workspace, equipo, organización (en escritorio) |
| **organización** | Lo mismo en la versión web heredada | Solo web | mezclarlo con «espacio» en un flujo |
| **equipo** | La computadora donde está instalada la app | Escritorio (sesión, accesos) | dispositivo (se reserva para el dispositivo de los visitantes en GA4); «equipo» como grupo de personas |
| **integrante** | Persona que forma parte de un espacio o de una organización | Toda la app | miembro, usuario |
| **propietario** | Quien creó el espacio (o la organización) y lo administra | Toda la app | organizador, dueño, owner |
| **tablero** | El conjunto de gráficos de Monitoreo | Monitoreo, chat de monitoreo | dashboard |
| **tag**, **trigger**, **variable**, **workspace**, **versión** | Entidades de GTM, en minúscula | Toda la app | etiqueta, activador, disparador, espacio de trabajo |
| **seguimiento** / **medir** | Lo que la app configura para medir un elemento o evento (sustantivo / verbo) | Chat, Pendientes, textos de ayuda | tracking, trackear, trackeo |
| **evento** | Lo que se mide (clic, compra, envío de formulario) | Catálogo, Knowledge, chat | hit, conversión (salvo en Google Ads) |
| **plataforma** | Destino de los eventos (GA4, Google Ads, Meta, TikTok…) | Detalle de propiedad, chat | destino, partner, integración |
| **rol constructor** | Rol de la propiedad que arma los eventos en el sitio | Detalle de propiedad, chat | builder, captura, emisor |
| **rol distribuidor** | Rol de la propiedad que envía los eventos a las plataformas. Una propiedad puede tener ambos roles | Detalle de propiedad, chat | tracking (nunca en texto visible para este rol), hub, receptor |
| **no gestionado / no gestionada** | Contenedor, tag o trigger que existe en GTM pero la app no creó ni administra (lo lee, no lo modifica) | Pendientes, detalle de propiedad | externo, ajeno, legado |
| **estilo de etiquetado** | Cómo se arman los tags de una propiedad: «SDK de {APP_NAME}», «Nativo de GTM» o «Ambos» | Detalle de propiedad | modo, tipo de tag |
| **alcance** | Dónde aplica una propiedad o un seguimiento: «Dominio», «Subdominio» o «Rutas» | Detalle de propiedad, formulario del chat | scope, filtro de página |
| **QA** / **validar** | La prueba automática en el navegador (proceso / verbo) | Pendientes, chat | preview, test, verificar |
| **QA manual** | La revisión que hace una persona cuando la automática no alcanza | Pendientes | revisión humana, preview manual |
| **aprobar la publicación** | Decisión humana antes de publicar, en la sección Aprobación | Aprobación | autorizar |
| **publicar** | Subir una versión a GTM (solo una persona) | Aprobación, Historial | deployar, subir |
| **revertir** | Volver a una versión publicada anterior | Historial, correos | rollback |
| **corregir** | Arreglar un evento publicado que dejó de funcionar | Catálogo, Monitoreo | reparar |
| **enlace** / **correo** | Link / dirección de correo | Toda la app | link, email, mail |
| **conectar** / **desconectar** | Vincular o soltar un servicio externo (Google, GA4, ChatGPT, Cloudflare, plataforma) | Ajustes, detalle de propiedad | vincular/desvincular, integrar |
| **modo demo** | La versión de demostración sin backend | Demo | sandbox |
| **Pendientes, Aprobación, Catálogo, Knowledge, Monitoreo, Historial, Ajustes** | Nombres de secciones, con mayúscula y sin comillas. «Knowledge» no se traduce | Navegación y textos | sinónimos de sección |

### 2. Estados (badges): una palabra estándar por situación

| Área | Estados | Significado de cada uno | Reemplaza a |
|---|---|---|---|
| Eventos: Catálogo y Monitoreo | **Activo · Degradado · Fallido · Pendiente · Inactivo** | Llega bien · llega mucho menos de lo esperado · dejó de llegar · tiene una corrección abierta que espera validación o aprobación · todavía sin datos para evaluarlo | Normal, Todo normal, Caído, Sin datos |
| Eventos que un rollback sacó de la versión publicada (Catálogo e Historial) | **Revertido** (filtro «Revertidos») | Ya no está en la versión publicada; no se valida ni se monitorea | Inactivo (para este caso) |
| Monitoreo, aviso extra | **Atípico** | Subida inusual de volumen | Crecimiento atípico |
| QA de un tag (Pendientes) | **Pendiente · Validando · Aprobado · En revisión · Bloqueado · Rechazado · Pausado** | Sin validar · QA corriendo · pasó la validación (automática o manual) · necesita QA manual · la página bloqueó la automatización · lo rechazó una persona · quedó inerte en la versión | Requiere revisión, Revisión, En revisión manual, Aprobado manualmente (pasa a «Aprobado» + detalle «manual») |
| Filtros de Pendientes | **Todos · Pendientes · Aprobados · En revisión · Bloqueados · Rechazados** | Plural de los estados de arriba | Revisión |
| Cambios por publicar (Aprobación) | **Agregado · Modificado · Eliminado · Pausado** | Tipo de cambio en el workspace | Editado, Queda en pausa |
| Historial de versiones | **Vigente · Publicada · Revertida · Por eliminar** | En vivo ahora · publicada antes · se volvió a ella o desde ella · borrado programado | Rollback, «Se elimina en N días» como badge (el plazo va en el detalle) |
| Conexiones (Google GTM/GA4, ChatGPT, cuenta de Google, propiedad, vínculo GA4) | **Conectada · Desconectada · Vencida** | Funciona · sin conectar o quitada · hay que reconectar | Sin conectar, Requiere reconectar, Vinculado, Revisar vínculo |
| Plataformas | **Conectada · Pendiente · Fallida** | Base instalada y publicada · instalada sin publicar · error al instalar | Conectado (masculino) |
| SDK de la propiedad | **Instalado · Sin instalar · Verificando** | Estado del SDK en el contenedor | No instalado, Verificando... |
| Pasos del proceso en el chat | **Pendiente · En curso · Listo · En revisión · Rechazado · Fallido · Omitido** | Estado de cada etapa | Completado, Con problema, No fue necesario |
| Espacios (escritorio) | Roles **Propietario · Integrante**; permiso **Puede publicar · No puede publicar**; invitaciones **Pendiente · Vencida · Aceptada** | Rol en el espacio, permiso y estado de invitación | Organizador, Miembro |
| Organizaciones (web heredada) | **Propietario · Administrador · Integrante**; por propiedad **Lector · Editor · Aprobador · Administrador** | Roles RBAC | Miembro, Usuarios (la pestaña de Ajustes es «Integrantes») |

Reglas: un badge es una palabra (o dos si es inevitable, como «En revisión»), sin punto, en singular y con el género del sustantivo que describe (conexión → Conectada; SDK → Instalado). El detalle o el plazo van fuera del badge.

### 3. Verbos de botón (la misma acción, el mismo verbo)

| Verbo | Cuándo se usa | No usar |
|---|---|---|
| **Agregar** | Sumar algo a una lista de la app (propiedad, plataforma, evento, parámetro, gráfico) | Añadir, Crear (para eso) |
| **Crear** | Algo que no existía y nace con identidad propia (cuenta, espacio, invitación, contenedor en GTM) | Generar, Nuevo |
| **Editar** | Abrir un formulario para cambiar algo existente | Modificar, Cambiar |
| **Guardar** | Confirmar cambios de un formulario | Aplicar, Actualizar |
| **Quitar** | Sacar algo de la app sin destruirlo en su origen (propiedad, plataforma, acceso, equipo) | Remover, Desvincular |
| **Eliminar** | Borrado definitivo (versión del historial, organización, evento o parámetro de Knowledge, conversación) | Borrar |
| **Conectar / Desconectar / Reconectar** | Servicios externos | Vincular, Desvincular, Autorizar |
| **Sincronizar** | Traer de nuevo los datos de GTM, GA4 o plataformas | Actualizar, Refrescar |
| **Validar / Volver a validar** | Correr QA / repetirlo | Ejecutar QA, Revalidar |
| **Aprobar / Rechazar** | Decisión humana (QA manual y publicación) | Autorizar, Denegar |
| **Publicar** | Publicar una versión | Subir |
| **Revertir** | Volver a una versión anterior de GTM | Rollback |
| **Volver a la versión anterior** | Devolver el servicio (Worker) de un espacio a la versión que tenía antes de una actualización que no respondió bien. No toca los datos; distinto de «Revertir», que es para versiones de GTM | Rollback, Revertir (para el espacio), Deshacer |
| **Retomar** | Continuar la creación de un espacio que quedó a medias desde el paso donde se detuvo | Reanudar, Continuar, Reintentar (para eso) |
| **Eliminar y empezar de nuevo** | Borrar de Cloudflare una creación de espacio a medias, siempre con confirmación, para crear otro desde cero | Borrar, Reiniciar, Limpiar |
| **Crear otro espacio** | Crear un espacio adicional a propósito cuando la cuenta de Cloudflare ya tiene uno completo de la persona | Nuevo espacio, Agregar espacio |
| **Corregir** | Arreglar un evento publicado | Reparar |
| **Invitar** / **Revocar** | Enviar una invitación / anular una invitación o enlace pendiente | Quitar invitación |
| **Copiar** (→ «Copiado») | Copiar al portapapeles | |
| **Reintentar** | Repetir la carga después de un error | Volver a cargar, Consultar de nuevo |
| **Volver** | Navegar atrás | Regresar, Atrás |
| **Cancelar** | Cerrar un `AlertDialog` sin hacer nada | Cerrar (en ese caso) |
| **Elegir** | Escoger de una lista («Elige una propiedad») | Seleccionar (se reserva para casillas: «Seleccionar todas») |
| **Ver detalle** | Abrir el detalle de algo | Ver detalles, Detalle de |

### 4. Patrones de mensaje

- **Botones**: infinitivo, con objeto cuando hace falta («Agregar propiedad»), sin punto. El título de una confirmación usa el mismo verbo que su botón («¿Eliminar esta versión?» → «Eliminar»).
- **Instrucciones**: imperativo de tú («Elige una propiedad», «Revisa tu conexión»).
- **Errores**: qué pasó y qué hacer, 1 o 2 oraciones con punto («No se pudo guardar la descripción.»). Para reintentar, siempre «Inténtalo nuevamente.». Genérico: «No se pudo completar la solicitud. Inténtalo nuevamente.».
- **Éxito (toast)**: una oración breve en pasado («Se guardaron los cambios.», «Agregaste {alias}.»), un toast por acción.
- **Vacío**: «Todavía no hay …» (no «Aún no») más qué hacer si aplica.
- **Carga**: gerundio con puntos suspensivos tipográficos («Cargando…»).
- **Puntuación**: oraciones completas con punto; títulos, botones, badges, etiquetas, opciones y placeholders sin punto.
- **`aria-label`**: acción más objeto en infinitivo («Quitar {alias}»), sin punto.

## Qué falta definir aquí

- Convención de nombres de branches y commits.

## Instrucción para el agente de IA

Completa este archivo cuando surjan convenciones nuevas que no cubran los demás archivos; no dupliques lo que ya está en `API.md`, `DATABASE.md`, `ARCHITECTURE.md` o `CODING_STYLE.md`.
