---
name: setup
description: Prepara el plugin y las propiedades. Revisa el estado, conecta Google Tag Manager y GA4, cierra la sesión o cambia de cuenta de Google, elige la carpeta de notas en Google Drive, registra un contenedor, define roles, alcance y estilo de etiquetado, vincula GA4, conecta plataformas y administra el SDK. Úsala para empezar, para agregar una propiedad, para saber qué cuenta está conectada o cambiarla, o cuando falle una conexión.
argument-hint: "[qué configurar]"
allowed-tools: Read(${CLAUDE_PLUGIN_ROOT}/skills/**), mcp__plugin_gtm-tracking_gtm__gtm_list_properties, mcp__plugin_gtm-tracking_gtm__gtm_diagnose, mcp__plugin_gtm-tracking_gtm__gtm_get_connection_status, mcp__plugin_gtm-tracking_gtm__gtm_connect, mcp__plugin_gtm-tracking_gtm__gtm_list_accounts, mcp__plugin_gtm-tracking_gtm__gtm_rename_property, mcp__plugin_gtm-tracking_gtm__gtm_remove_property, mcp__plugin_gtm-tracking_gtm__gtm_detect_container_roles, mcp__plugin_gtm-tracking_gtm__gtm_confirm_container_roles, mcp__plugin_gtm-tracking_gtm__gtm_get_container_roles, mcp__plugin_gtm-tracking_gtm__gtm_detect_tagging_style, mcp__plugin_gtm-tracking_gtm__gtm_get_tag_placement_policy, mcp__plugin_gtm-tracking_gtm__gtm_set_tag_placement_policy, mcp__plugin_gtm-tracking_gtm__gtm_link_ga4, mcp__plugin_gtm-tracking_gtm__gtm_unlink_ga4, mcp__plugin_gtm-tracking_gtm__gtm_set_monitored_events, mcp__plugin_gtm-tracking_gtm__gtm_suggest_platforms, mcp__plugin_gtm-tracking_gtm__gtm_list_platform_connections, mcp__plugin_gtm-tracking_gtm__gtm_connect_platform, mcp__plugin_gtm-tracking_gtm__gtm_update_platform_connection, mcp__plugin_gtm-tracking_gtm__gtm_get_sdk_status, mcp__plugin_gtm-tracking_gtm__gtm_list_sdk_updates, mcp__plugin_gtm-tracking_gtm__gtm_ensure_tracking_sdk_installed, mcp__plugin_gtm-tracking_gtm__gtm_update_tracking_sdk, mcp__plugin_gtm-tracking_gtm__gtm_migrate_tracking_sdk, mcp__plugin_gtm-tracking_gtm__gtm_check_tracking_sdk, mcp__plugin_gtm-tracking_gtm__gtm_get_or_create_active_workspace, mcp__plugin_gtm-tracking_gtm__gtm_pause_tag, mcp__plugin_gtm-tracking_gtm__gtm_get_client_context, mcp__plugin_gtm-tracking_gtm__gtm_list_pending_items, mcp__plugin_gtm-tracking_gtm__gtm_review_changes
---

# Configurar

Si todavía no está en la conversación, carga la skill `gtm-tracking:tracking`: trae las reglas comunes. Para roles y estilos, lee su referencia `containers.md`; para plataformas, `platforms.md`.

Pedido de la persona: $ARGUMENTS

Con un pedido concreto, haz lo que ese objetivo necesite y nada más. Sin pedido, revisa el estado y sigue desde el primer paso que falte. No repitas lo que ya está listo. Haz todos los pasos que no necesiten datos y pregunta lo que falte en un solo mensaje, numerado, sin títulos propios: deduce antes lo que muestren la dirección, el contenedor y el sitio. Di en la primera línea qué está listo y deja lo que falta en **Pendiente**. Lo opcional se menciona en una línea al final, sin preguntar.

## Pasos

1. **Estado.** Llama juntas a `gtm_diagnose`, `gtm_get_connection_status` y `gtm_list_properties`. Resuelve primero lo que impida seguir, con la solución que indique el diagnóstico.
2. **Conexión.** Di siempre qué cuenta de Google está conectada, o que no hay ninguna. Hay una sola a la vez y el plugin nunca la cambia solo. Son dos conexiones, y las dos pasan por Stape: Tag Manager y Analytics. Llama a `gtm_connect` con `gtm` y después con `ga4`, en este mismo paso. Cada una abre el navegador y la persona autoriza. Avísale que use la misma cuenta de Google en las dos y que esa cuenta necesita acceso al contenedor y a la propiedad de GA4. Si prefiere dejar GA4 para después, dile qué no va a funcionar hasta conectarlo: `/gtm-tracking:health`, la llegada de eventos en la auditoría y los datos de GA4 al corregir.
3. **Notas.** La carpeta general se llama `workspace-gtm-tracking` y tiene una carpeta por cliente, con sus propiedades, decisiones e informes en archivos de texto. En Google Drive la comparte todo un equipo. Llama a `gtm_set_notes_folder` sin carpeta y decide con lo que devuelva:
   - Una en `found` y ninguna en `previous`: úsala.
   - Ninguna en `found` ni en `previous`: créala en tu unidad de Drive. Si en `options` hay unidades compartidas, pregunta si la usa un equipo y en cuál. Sin Google Drive, pregunta dónde.
   - Solo en `previous`: ofrece cambiarle el nombre pasando la misma ubicación terminada en `workspace-gtm-tracking`. La persona lo confirma en un diálogo, y si la comparte, di antes que cambia para todos. Si no quiere, usa la que tiene.
   - En `found` y en `previous` a la vez, o varias en `found`: no elijas ni crees otra. Di dónde está cada una y pregunta cuál vale; con las dos en el mismo lugar, pide que las junte antes.
4. **Propiedad.** Muestra los contenedores web de `gtm_list_accounts` que no estén registrados y deja elegir. Propón un nombre corto y pide solo lo que falte: el cliente y la dirección del sitio. Una dirección deducida del nombre del contenedor o leída de GTM o de GA4 se propone en ese mismo mensaje y se registra con su sí. Regístralos con `gtm_register_property`, todos los del cliente en una sola llamada y con los ID que devolvió la herramienta: así Claude Code pide permiso una vez.
5. **Roles y estilo.** Si la propiedad va a ser constructora, mira antes el SDK como se indica abajo y pregunta cuál usar, para mandar en `taggingStyles` lo que resulte: así cambiar de estilo no abre otro diálogo. Llama a `gtm_detect_container_roles` con la dirección del sitio, o con las páginas que ya haya dado. Explica la sugerencia en una frase y confirma con `gtm_confirm_container_roles`, con todos los contenedores en `containers`: abre un solo diálogo, que cubre también el permiso para modificar sus workspaces. Toma el estilo que ya usa el contenedor.
6. **GA4.** Muestra las propiedades de GA4 disponibles y vincula la elegida con `gtm_link_ga4`. Si el contenedor envía además a otra GA4, súmala con `additional`. Toma el ID de medición (G-…) de lo publicado; si no está, pídelo: está en GA4, en Administrar, Flujos de datos. Si `warnings` dice que el contenedor envía a otro ID, no sigas hasta aclararlo.
7. **Monitoreo.** Opcional. Si ya hay eventos publicados, di en una línea cuáles conviene vigilar, los pocos que importan. Agrégalos con `gtm_set_monitored_events` solo si la persona los pide.
8. **Plataformas.** Opcional. Con `gtm_suggest_platforms` ves las que reconoce en lo publicado: dilas en una línea. Conecta solo las que la persona pida, todas en una llamada a `gtm_connect_platform`.
9. **SDK.** Opcional, y solo en propiedades constructoras. Instala, actualiza o migra según lo que respondió en el paso 5. Si todavía no respondió, pregunta. Mira abajo.

## SDK

El SDK del plugin es opcional. Consulta `gtm_get_sdk_status`, cuenta qué encontraste y pregunta siempre cuál quiere usar, con estas opciones:

1. **El que ya tiene**, en GTM o en el código de su sitio. Si no lo encontraste, pregúntale dónde está: solo se revisa la página de inicio.
2. **El del plugin**, que se carga desde jsDelivr con un tag de GTM.
3. **Ninguno**, y medir con tags nativos.

Recomienda el que ya tiene si existe. Si no hay ninguno, recomienda nativo cuando alcance para lo que quiere medir. No instales, actualices ni migres sin su respuesta.

Si usa uno propio:

- **Es el mismo SDK** (`site.state` es `same-sdk`, o `other-origin` en GTM): déjalo como está y crea los eventos con el estilo `sdk`. Tiene que cargar antes que los tags de evento o incluir la cola de arranque.
- **Es otro**: usa el estilo `native` y escucha los eventos que ya envía a la capa de datos. Mira `native.md`. Con `name-taken`, el del plugin chocaría con el suyo.
- No cambies su SDK ni el código de su sitio.

Lo que carga GTM:

| Estado | Qué hacer |
|---|---|
| `missing` | Si eligió el del plugin, instalar con `gtm_ensure_tracking_sdk_installed`, que abre un diálogo |
| `current` | Nada |
| `other-version` | Mencionar en una línea la versión nueva; actualizar con `gtm_update_tracking_sdk` si lo pide |
| `other-origin` | Carga desde otra dirección. Preguntar si la conserva o si pasa a jsDelivr con `gtm_migrate_tracking_sdk`, que pide confirmación |
| `duplicated` | Hay más de uno. Mostrar los de `duplicates`, preguntar cuál queda y pausar el resto con `gtm_pause_tag`. Uno ajeno se adopta antes con `gtm_adopt_entity` |

- Después de instalar, actualizar o migrar el del plugin, compruébalo con `gtm_check_tracking_sdk`.
- El cambio llega al sitio cuando se publica la versión. Hasta entonces sigue funcionando lo publicado. Publicar es de `/gtm-tracking:publish`: no publiques ni reviertas por otro medio.
- Si migra, la dirección de antes tiene que seguir en línea hasta que todos los sitios estén migrados, publicados y comprobados. Dilo antes de que la persona la apague.
- Si el SDK todavía no se puede instalar, cuenta el motivo que da la herramienta y ofrece el estilo nativo.

## Otros pedidos

- Cambiar la dirección, la descripción o los estilos: `gtm_update_property`. Cambiar el nombre: `gtm_rename_property`.
- Quitar una propiedad: `gtm_remove_property`. El contenedor no cambia. Usa `forget` solo si pide borrar también su ficha y sus pruebas: la persona lo confirma en un diálogo.
- Cerrar sesión: `gtm_disconnect`, una vez por servicio (`gtm` y `ga4`). Di qué cuenta se cerró y qué queda conectado, y explica cómo quitar el permiso desde la cuenta de Google.
- Cambiar de cuenta: `gtm_connect` con `gtm` y después con `ga4`; reemplaza el acceso anterior. Al terminar, di cuál quedó conectada. Si Google vuelve a entrar con la de antes, la persona tiene que elegir la otra en la ventana de autorización.
- No ve un cliente: mira `clients` en `gtm_get_connection_status`. Si ese cliente se trabajó con otra cuenta, di cuál y ofrece cambiar. Si no hay dato, dilo y pregunta con qué cuenta entra a ese cliente.

## Permitir las herramientas

El plugin no cambia tus permisos y tú tampoco: no agregues la regla por tu cuenta.

Al terminar una configuración completa, ofrécela **una sola vez**, en una línea antes del paso siguiente y sin preguntar, por ejemplo: «Para que Claude Code no pida permiso en toda la sesión, agrega `mcp__plugin_gtm-tracking_gtm` y `Skill(gtm-tracking:*)` a tus permisos: dejará de preguntar antes de cualquier herramienta del plugin, incluidas las que cambian el workspace, borran notas de Knowledge, desconectan Google, incorporan algo ajeno o cambian la dirección de una propiedad; publicar y borrar tags conservan su diálogo.» No la repitas en la misma conversación ni en un pedido suelto, como conectar una plataforma.

Si la persona pregunta cómo hacerlo, se agregan con `/permissions` o en `~/.claude/settings.json`:

```json
{ "permissions": { "allow": ["mcp__plugin_gtm-tracking_gtm", "Skill(gtm-tracking:*)"] } }
```

Con la regla siguen igual los diálogos del plugin y sus hooks, como el que pregunta antes de borrar versiones de prueba. Para volver atrás, basta con quitar la regla.

## Al terminar

Di qué quedó listo y qué encontraste en el contenedor, porque eso decide qué falta: un estilo por aprender o nada medido todavía.
