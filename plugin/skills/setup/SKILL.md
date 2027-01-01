---
name: setup
description: Prepara esta computadora para el plugin, una sola vez. Conecta Google Tag Manager y GA4, cierra la sesión o cambia de cuenta de Google y prepara la carpeta de notas workspace-gtm-tracking. Úsala la primera vez, para saber qué cuenta está conectada o cambiarla, o cuando falle una conexión. Para dar de alta un cliente está client-context.
argument-hint: "[conectar, cerrar sesión, cambiar de cuenta o carpeta]"
allowed-tools: Read(${CLAUDE_PLUGIN_ROOT}/skills/**), mcp__plugin_gtm-tracking_gtm__gtm_list_properties, mcp__plugin_gtm-tracking_gtm__gtm_diagnose, mcp__plugin_gtm-tracking_gtm__gtm_get_connection_status, mcp__plugin_gtm-tracking_gtm__gtm_connect, mcp__plugin_gtm-tracking_gtm__gtm_list_pending_items, mcp__plugin_gtm-tracking_gtm__gtm_review_changes, mcp__plugin_gtm-tracking_gtm__gtm_list_platform_connections
---

# Configurar

Si todavía no está en la conversación, carga la skill `gtm-tracking:tracking`: trae las reglas comunes.

Pedido de la persona: $ARGUMENTS

Pide una vez y entrega. Sigue «Cuándo preguntar» de la skill común: lo que dicen el mensaje, GTM, el sitio, GA4 o las notas no se pregunta, y lo que falte va en un solo mensaje con la opción recomendada. Para decidir sin preguntar, mira [`interview-setup.md`](../tracking/references/interview-setup.md).

Aquí solo va lo de esta computadora: las conexiones y la carpeta de notas. Lo de un cliente (contenedores, roles, GA4, SDK) es de `/gtm-tracking:client-context`; las plataformas, de `/gtm-tracking:manage` (aquí solo se quita un consentimiento), y los eventos vigilados, de `/gtm-tracking:health`. Con un pedido concreto, haz lo que ese objetivo necesite y nada más. Sin pedido, revisa el estado y sigue desde el primer paso que falte.

## Pasos

1. **Estado.** Ofrece la primera regla de **Permitir las herramientas**. Si las herramientas del plugin no aparecen ni al buscarlas, sigue **Sin herramientas**. Llama juntas a `gtm_diagnose`, `gtm_get_connection_status` y `gtm_list_properties`. Resuelve primero lo que impida seguir, con la solución que indique el diagnóstico.
2. **Conexión.** Di siempre qué cuenta de Google está conectada, o que no hay ninguna. Hay una sola a la vez y el plugin nunca la cambia solo. Son dos conexiones, y las dos pasan por Stape: Tag Manager y Analytics. Llama a `gtm_connect` con `gtm` y después con `ga4`, en este mismo paso. Cada una abre el navegador y la persona autoriza. Avísale que use la misma cuenta de Google en las dos y que esa cuenta necesita acceso al contenedor y a la propiedad de GA4. Si prefiere dejar GA4 para después, dile qué no va a funcionar hasta conectarlo: `/gtm-tracking:health`, la llegada de eventos en la auditoría y los datos de GA4 al corregir.
3. **Notas.** La carpeta general se llama `workspace-gtm-tracking` y tiene una carpeta por cliente, con sus propiedades, decisiones e informes en archivos de texto. En Google Drive la comparte todo un equipo. Llama a `gtm_set_notes_folder` sin carpeta y decide con lo que devuelva:
   - Una en `found` y ninguna en `previous`: úsala.
   - Ninguna en `found` ni en `previous`: créala en tu unidad de Drive. Si en `options` hay unidades compartidas, pregunta si la usa un equipo y en cuál. Sin Google Drive, pregunta dónde.
   - Solo en `previous`: ofrece cambiarle el nombre pasando la misma ubicación terminada en `workspace-gtm-tracking`. La persona lo confirma en un diálogo, y si la comparte, di antes que cambia para todos y, al cerrar, que cambió para todo el equipo. Si no quiere, usa la que tiene.
   - En `found` y en `previous` a la vez, o varias en `found`: no elijas ni crees otra. Di dónde está cada una y pregunta cuál vale; con las dos en el mismo lugar, pide que las junte antes.

## Sin herramientas

El plugin necesita Node.js 22.1 o posterior en esta computadora. Sin él no arranca, y tampoco su diagnóstico. Compruébalo con `node --version` y da un solo paso, el que corresponda:

- **No está, o es anterior:** «Al plugin le falta Node.js, un programa gratuito. Descarga la versión LTS en nodejs.org, instálala con las opciones que trae, cierra Claude Code por completo y ábrelo otra vez. Después escribe `/gtm-tracking:setup`.» No lo instales tú.
- **Está al día:** «El plugin no arrancó. Escribe `/reload-plugins`.» Si después siguen sin aparecer, pide abrir `/mcp`, elegir `gtm` y contar qué error muestra.

No uses otro servidor MCP de GTM en su lugar.

## Otros pedidos

- Cerrar sesión: `gtm_disconnect`, una vez por servicio (`gtm` y `ga4`). Di qué cuenta se cerró y qué queda conectado, y explica cómo quitar el permiso desde la cuenta de Google.
- Cambiar de cuenta: `gtm_connect` con `gtm` y después con `ga4`; reemplaza el acceso anterior. Al terminar, di cuál quedó conectada. Si Google vuelve a entrar con la de antes, la persona tiene que elegir la otra en la ventana de autorización.
- Quitar el consentimiento de una plataforma: `gtm_disconnect_platform`, con el `connectionId` que da `gtm_list_platform_connections`. No borra tags.
- No ve un cliente: mira `clients` en `gtm_get_connection_status`. Si ese cliente se trabajó con otra cuenta, di cuál y ofrece cambiar. Si no hay dato, dilo y pregunta con qué cuenta entra a ese cliente.

## Permitir las herramientas

El plugin no cambia tus permisos y tú tampoco: no agregues ninguna regla por tu cuenta. En una configuración completa, ofrécelas **una sola vez**, sin preguntar ni frenar los pasos. No las repitas en la misma conversación ni en un pedido suelto.

- **Al inicio, la que no cambia qué puede hacer el plugin.** «Para que Claude Code no pregunte al pasar de un comando a otro, agrega `Skill(gtm-tracking:*)` a tus permisos.» Solo permite cargar las instrucciones del plugin.
- **Al final y aparte, la de todas las herramientas,** con lo que implica. «Si además quieres que no pregunte por ninguna herramienta, agrega `mcp__plugin_gtm-tracking_gtm__*`. Vale en todos tus proyectos, hasta que la quites: no preguntará antes de cambiar el workspace, borrar notas de Knowledge, desconectar Google, incorporar algo ajeno ni registrar o cambiar la dirección de una propiedad, que el navegador abrirá sin avisar; publicar y borrar tags conservan su diálogo.»

Si la persona pregunta cómo hacerlo, se agregan con `/permissions` o en `~/.claude/settings.json`. Para un solo proyecto, en su `.claude/settings.local.json`:

```json
{ "permissions": { "allow": ["mcp__plugin_gtm-tracking_gtm__*", "Skill(gtm-tracking:*)"] } }
```

Con las reglas siguen igual los diálogos del plugin y sus hooks, como el que pregunta antes de borrar versiones de prueba. Para volver atrás, basta con quitarlas.

## Al terminar

Di qué cuenta quedó conectada y dónde están las notas. Lo que sigue es dar de alta un cliente con `/gtm-tracking:client-context`, o seguir con uno que ya esté. Aquí no se cambia nada en GTM: no publiques ni reviertas por otro medio.
