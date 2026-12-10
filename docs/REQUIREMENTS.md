# REQUIREMENTS.md

Requerimientos funcionales: qué hace el sistema y qué se ve en cada pantalla.

## 1. Resumen: qué es el software y cómo se usa

Es una **app híbrida** de escritorio para Windows (`ARCHITECTURE.md` 2.2 y 2.3): chat conversacional como entrada principal, con paneles visuales para lo que un chat no comunica bien (diffs, estado de QA, aprobaciones, historial). No es un chat puro ni un tablero puro: es intencionalmente las dos cosas.

### 1.1 Pantallas

1. **Ajustes (conexiones)**: modelo de IA, conexión con GTM y GA4 mediante Stape, propiedades y espacio.
2. **Chat**: donde se piden los cambios en lenguaje natural.
3. **Pendientes**: tags acumulados en el workspace, cada uno con su estado de QA.
4. **Aprobación**: diff de lo que se va a publicar, evidencia del QA, aprobar o rechazar.
5. **Catálogo**: tabla en vivo de todo lo publicado, filtrable, con detalle por evento.
6. **Historial**: versiones publicadas por propiedad, con opción de revertir.
7. **Preferencias de notificación**: qué avisos llegan por correo.
8. **Monitoreo**: salud operativa del seguimiento con datos de GA4 (tablero, alertas y chat de métricas de solo lectura).

Además, **Knowledge** guarda el vocabulario de eventos y parámetros del espacio (`ARCHITECTURE.md` 12.6).

### 1.3 Cómo se siente usarlo

- **El chat es donde se piden cosas, no donde se aprueban.** Aprobar es siempre un clic explícito en un panel, aunque se diga «publícalo» en el chat.
- **Nunca se ve el ruido técnico**: versiones de intento, mecánica de Environments, reintentos internos. Solo llega el resultado.
- **Se puede trabajar solo desde Pendientes**, sin usar el chat, si se prefiere una vista de lista de tareas.

### 1.4 Catálogo de funcionalidades

**Creación y gestión del seguimiento**

- Crear tags, triggers y variables en GTM a partir de instrucciones en lenguaje natural (herramientas `gtm_*`, `API.md` §6).
- Reutilizar tags, triggers y variables existentes por nombre, con desambiguación explícita si hay más de una coincidencia (`gtm_find_entity_by_name`).
- Respetar lo que ya existía en el contenedor antes de conectarlo, sin tocarlo ni documentarlo salvo que se pida.
- Adoptar una entidad existente para que pase a gestionarla la app (`gtm_adopt_entity`, botón «Sincronizar» del Catálogo).
- Acumular cambios pedidos en distintos momentos en un mismo workspace, para publicarlos juntos (`ARCHITECTURE.md` 5).
- Aislar un cambio en su propio workspace cuando se pide explícitamente, para aprobarlo y publicarlo por separado (`ARCHITECTURE.md` 5.3).
- Trabajar sobre dos o más propiedades a la vez, incluidos los casos en que un tag de una propiedad depende de un evento emitido por otra (`ARCHITECTURE.md` 12).
- Encontrar en la página el botón o enlace que la persona describe en lenguaje simple («el botón verde que dice Cotizar»), sin CSS ni IDs, con una captura para confirmar si hay ambigüedad (`ARCHITECTURE.md` 7.6).
- Reconocer cuando el pedido describe un componente repetido («todos los productos», «todos los CTA del footer») y medirlo con un solo tag y un solo trigger que cubran todas las instancias, nunca con una configuración por cada una (`ARCHITECTURE.md` 7.6).
- Razonar como un ingeniero de seguimiento antes de tocar GTM: intención real, alcance (único o patrón), si una URL es referencia o restricción, excepciones acumuladas, reutilización antes de crear, dependencias existentes y la fuente de dato más confiable. Nunca convertir literalmente una frase en un tag, trigger o variable (`CHAT_SYSTEM_PROMPT`, `apps/backend/src/ai/chat-prompt.ts`).

**Validación y pruebas (QA)**

- Validar la sintaxis y detectar patrones peligrosos en Custom HTML antes de enviarlo a GTM (`SECURITY.md` §20).
- Pre-chequeo gratuito de compilación contra GTM, sin gastar una versión real (`ARCHITECTURE.md` 8).
- Probar en un navegador automatizado real que cada evento se dispara y llega con los parámetros correctos, sin afectar producción (`ARCHITECTURE.md` 7).
- Probar varios eventos pendientes en una sola pasada.
- Corregir automáticamente errores de bajo riesgo (selectores, configuración de triggers) y reintentar, con un límite de intentos por cambio.
- Detectar cuándo un error no se puede corregir automáticamente y detener los reintentos, explicando la razón.
- Probar de punta a punta un evento que cruza dos propiedades (`ARCHITECTURE.md` 12.3).

**Publicación y control de versiones**

- Publicar solo lo que pasó las pruebas, dejando pausado (sin bloquear lo demás) lo que todavía no está listo.
- Exigir aprobación humana explícita, verificada en el servidor, antes de cualquier publicación real, sin excepción y sin importar lo que diga el chat (`SECURITY.md` §0).
- Revertir a una versión publicada anterior sin rehacer el ciclo de pruebas.
- Mantener limpio el historial de versiones de GTM, borrando los intentos de prueba fallidos (`ARCHITECTURE.md` 8.4).

**Documentación**

- Mantener un catálogo permanente de todo lo publicado: evento, tag, trigger, condición exacta y cada parámetro con su tipo y origen (`published_events_catalog`, `DATABASE.md`).
- Mostrar ese catálogo como tabla filtrable y ordenable.
- Abrir el detalle completo de cualquier evento publicado, incluida la evidencia del último QA que pasó.
- Exportar el catálogo (todo o filtrado) a `.xlsx` o `.csv`.
- Responder en el chat preguntas sobre lo publicado sin abrir el catálogo (`gtm_query_catalog`).
- Validar en vivo lo publicado, a pedido («Volver a validar») o de forma automática (`ARCHITECTURE.md` 7.14).

**Configuración y control de acceso**

- Elegir el modelo de IA (proveedor y modelo) por persona, en cualquier momento.
- Guardar la API key del modelo cifrada, sin mostrarla completa después de guardarla (`SECURITY.md` 15.4).
- Mantener las credenciales de GTM separadas de la elección del modelo de IA (`SECURITY.md` 15.5).

**Notificaciones**

- Avisar cuando hay cambios listos para aprobar y cuando una publicación se completó.
- Avisar siempre, a todas las personas con acceso a la propiedad, cuando se ejecuta un rollback.
- Permitir a cada persona activar o desactivar los avisos opcionales.
- Los avisos dentro de la app son el canal principal; el correo es opcional (`ARCHITECTURE.md` 2.3).

**Monitoreo operativo (GA4)**, parte integrada del producto, nunca un producto o microservicio aparte:

- Ver el estado de salud del seguimiento por propiedad: eventos configurados en GTM frente a eventos observados en GA4.
- Detectar eventos que dejaron de llegar, degradados o con crecimiento anómalo respecto de su período previo.
- Alertar por correo ante caídas o degradación, con severidad y cooldown para evitar duplicados.
- Preguntar en el chat por métricas operativas («¿qué evento dejó de llegar?», «¿cuál cayó más que el promedio?»), siempre de solo lectura: nunca publica, no modifica GTM ni GA4 y no configura reglas.

### 1.5 Detalle de cada pantalla

**① Ajustes (conexiones)**

- Selector de dos pasos: proveedor de IA (Claude, Gemini, OpenAI, DeepSeek u OpenRouter) y modelo específico, con 1 o 2 opciones marcadas como recomendadas. Como alternativa a una API key, la suscripción de ChatGPT (`SECURITY.md` §27).
- Campo para pegar la API key propia; tras guardarla solo se muestra parcialmente (`sk-ant-••••1234`).
- Conexión con GTM y GA4 mediante Stape, con la cuenta de Google del correo de la persona, y botón «Sincronizar» que vuelve a leer cuentas, contenedores y propiedades (`SECURITY.md` §25).
- Lista de propiedades con su estado de conexión.
- Accesible en cualquier momento para cambiar de modelo o reconectar.

**② Chat**

- **Selector de propiedades obligatorio**: con 2 o más propiedades, no se puede escribir hasta marcar al menos una (selección múltiple, para trabajar sobre 2 propiedades en la misma conversación). Con 1 sola, se preselecciona. La protección real está en el backend (`restrictToolsToAccessibleProperties`, `apps/backend/src/ai/chat-tool-access.ts`); el selector es la conveniencia.
- Entrada de texto libre en lenguaje natural.
- Responde con lo que hizo (creó el tag X, encontró el trigger Y), sin detalles técnicos internos.
- Cada turno de trabajo se muestra como una tarjeta de proceso (`components/process-card.tsx`): título, estado (En curso, Listo, En revisión, Pendiente o Rechazado), pasos realizados, la pregunta o el dato que falta y, aparte, «Detalles» con elemento, evento, datos y página.
- Responde preguntas de documentación («¿qué eventos tenemos en la propiedad A?»).
- Si la persona describe un botón o enlace sin selector técnico, lo busca en la página por texto y accesibilidad; ante ambigüedad pide más detalle o muestra una captura, nunca adivina. Si el pedido describe un componente repetido, busca el patrón y confirma cuántas instancias encontró antes de crear el trigger (`ARCHITECTURE.md` 7.6).
- Con el estilo de etiquetado `sdk`, cada tag es una llamada declarativa a `window.tracker.registerEvent(config)` (SDK instalado una vez por propiedad, `ARCHITECTURE.md` 7.7), nunca un script que escribe listeners a mano. Con el estilo nativo usa tags de GTM o plantillas oficiales (`ARCHITECTURE.md` 7.13). El SDK se instala solo al conectar la propiedad o desde su detalle.
- Nunca publica, aunque se le pida: siempre deriva a Aprobación (`SECURITY.md` §0).

**③ Pendientes**

- Lista de tags acumulados en el workspace, cada uno como **contexto completo** (tag, parámetros, variables y triggers que lo componen, en una sola fila con su detalle), con el estado de QA del contexto según el glosario de `CONVENTIONS.md`.
- Los triggers y variables sin tag asociado no aparecen: no pasan QA por sí solos.
- El número de «Aprobación» en el menú cuenta exactamente lo que muestra esa pantalla: la propiedad que se está viendo (o todas en «Todos») y el workspace elegido, con la misma función que arma la lista (`lib/approval-scope.ts`, `lib/sidebar-badges.ts`). Los cambios de otras propiedades se avisan en la pantalla («Hay N cambios más listos para publicar en otras propiedades activas»).
- Por cada contexto «En revisión», una explicación en lenguaje simple de por qué no se pudo corregir automáticamente.
- Por cada contexto «Bloqueado» (la automatización chocó con un CAPTCHA o una detección de bots, `ARCHITECTURE.md` 7.9): el motivo en lenguaje simple y «Abrir QA manual», que abre la página real en el navegador de la persona (nunca otra corrida de la automatización). El SDK instalado en el sitio muestra ahí, en tiempo real, si el evento llega al dataLayer. Con eso, quien puede aprobar tiene «Aprobar» con nota obligatoria, auditada con quién y por qué, para sacar el tag del bloqueo cuando es persistente.
- Botón para validar todo lo pendiente (solo contextos de tags), incluidos los que están «En revisión» o «Bloqueado».

**④ Aprobación**

- Diff de lo que va a publicarse: qué se agrega, qué se modifica y qué se elimina.
- Evidencia del QA de cada tag (capturas, resultado de la prueba, parámetros capturados).
- Indicación clara de qué queda pausado y por qué.
- Los triggers y variables que cambian sin que cambie su tag, y los que no usa ningún tag, se listan aparte: son cambios que se van a publicar y quien revisa no puede perderlos de vista.
- Botón para aprobar (dispara la verificación en el servidor y la publicación real) y botón para rechazar o pedir ajustes.
- Si hay más de una propiedad involucrada (contrato de evento entre contenedores), muestra el orden de publicación sugerido sin bloquear otro orden (`ARCHITECTURE.md` 12.4).
- Botón «Declarar contrato de evento», visible solo para quien puede aprobar: el modelo propone el contrato en el chat, pero se registra aquí cuando una persona elige las 2 propiedades y los 2 tags involucrados y confirma (`POST /api/event-contracts`, `ARCHITECTURE.md` 12.2). El modelo nunca lo dispara por su cuenta.

**⑤ Catálogo**

- Tabla con buscador y filtros por propiedad, estado y rango de fechas.
- Columnas: evento, trigger, parámetros, estado y propiedad.
- Clic en una fila abre el detalle: tipo de tag, tipo de trigger, condición exacta, parámetros con nombre, tipo y origen, quién publicó, versión de GTM y evidencia del QA.
- Exportación a `.xlsx` y `.csv`.
- Acciones «Corregir» y «Volver a validar» por evento (`ARCHITECTURE.md` 7.14). La configuración de GTM no se edita desde aquí.

**⑥ Historial**

- Versiones publicadas por propiedad, con quién publicó y cuándo.
- Marca visual de la versión en vivo.
- «Revertir» en cada versión anterior, con confirmación explícita antes de ejecutar.

**⑦ Preferencias de notificación**

- Correo de contacto.
- Casillas para activar o desactivar los avisos de cambios listos para aprobar y de publicación completada.
- Indicador fijo, no desactivable, de que el aviso de rollback siempre está activo, con la razón visible.

**⑧ Monitoreo (GA4)**

- KPIs por evento y estado general por propiedad. Los valores internos `sin_datos`, `normal`, `degradado` y `caido` (`EventHealthStatus`, `ga4/evaluator.ts`) se muestran como Inactivo, Activo, Degradado y Fallido (glosario de `CONVENTIONS.md`), diferenciando una ventana sin datos confiables (latencia de GA4) de una caída real.
- Tendencia actual frente al período previo y variación porcentual por evento.
- Tabla de eventos por severidad y señales relevantes del momento.
- Reglas de alerta con severidad (`critical`, `attention`, `growth`, `normal`) y cooldown por regla para evitar correos duplicados.
- Destinatarios de alertas: quienes tienen `property_access` viewer o superior sobre el alias, más los roles `owner` y `admin` de la organización dueña del alias (`gtm_properties.organization_id`), filtrados por la preferencia `notifyGa4Alerts` (activa por defecto). La validación de acceso vive en `ga4/alerts.ts`, nunca en `notifications/service.ts`.
- Chat de métricas de solo lectura, con el mismo selector de propiedades y permisos del chat principal.
- GA4 se lee mediante la conexión de Stape de la persona y la propiedad de GA4 se vincula desde Ajustes (`ARCHITECTURE.md` 2.3, «Stape: cobertura de GA4»).

## Fuera de alcance

| Fuera de alcance | Estado | Nota |
|---|---|---|
| Contenedores server-side (sGTM) | No se soporta | Necesita su propio mecanismo (encabezados en vez de parámetros de consulta, `ARCHITECTURE.md` 7.5) |
| Canales de notificación además del correo (Slack, push) | No se soporta | Los avisos son dentro de la app y por correo |
| Plantillas de GTM propias (Custom Templates) | No se escriben | Necesitarían un validador de sandbox aparte (el JS de plantillas usa APIs inyectadas como `injectScript` o `copyFromWindow`, con permisos declarados). Sí se instalan las plantillas **oficiales** de la galería con `import_from_gallery` (`acknowledgePermissions: true`) solo cuando una persona conecta la plataforma, lo que registra un consentimiento en `platform_consents` (`SECURITY.md` §24, `ARCHITECTURE.md` 12.8). Los destinos son las 9 plataformas del catálogo (`gtm/platform-catalog.ts`): GA4, Google Ads, Floodlight, Meta, TikTok, Bing/UET, Clarity, LinkedIn y X/Twitter Ads; cualquier otra va por Custom HTML con el snippet oficial. Única plantilla no oficial: la base de TikTok (`luratic/TikTok`, `SECURITY.md` §24 c.1) |
| Monitoreo GA4 como producto o microservicio aparte | Nunca | Tablero, alertas y chat de métricas son parte del mismo producto (backend, frontend, permisos y base únicos, ver `CLAUDE.md`). Fragmentarlo exige una decisión explícita del usuario |

Permisos: en escritorio, los roles del espacio son Propietario e Integrante, con el permiso «Puede publicar» por persona (`ARCHITECTURE.md` 2.2). El código web heredado conserva roles por propiedad (`viewer`, `editor`, `approver`, `admin` sobre `property_access`, aplicados en `apps/backend/src/lib/authorize.ts`).

El trabajo pendiente está en `ROADMAP.md`.
