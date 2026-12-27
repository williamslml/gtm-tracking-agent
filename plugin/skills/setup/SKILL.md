---
name: setup
description: Prepara el plugin y las propiedades. Revisa el estado, conecta Google Tag Manager y GA4, elige la carpeta de notas en Google Drive, registra un contenedor, define roles, alcance y estilo de etiquetado, vincula GA4, conecta plataformas y administra el SDK. Úsala para empezar, para agregar una propiedad o cuando falle una conexión.
argument-hint: "[qué configurar]"
---

# Configurar

Si todavía no está en la conversación, carga la skill `gtm-tracking:tracking`: trae las reglas comunes. Para roles y estilos, lee su referencia `containers.md`; para plataformas, `platforms.md`.

Pedido de la persona: $ARGUMENTS

Con un pedido concreto, haz solo esa parte. Sin pedido, revisa el estado y sigue desde el primer paso que falte. No repitas lo que ya está listo. Di en la primera línea qué está listo, deja lo que falta en **Pendiente** y avanza de a un paso, sin títulos propios: una línea con el paso en que va («Paso 2 de 5.») y para qué sirve, y una sola pregunta al final. Lo opcional se puede dejar para después.

## Pasos

1. **Estado.** Llama juntas a `gtm_diagnose`, `gtm_get_connection_status` y `gtm_list_properties`. Resuelve primero lo que impida seguir, con la solución que indique el diagnóstico.
2. **Conexión.** Son dos, y las dos pasan por Stape: Tag Manager y Analytics. Llama a `gtm_connect` con `gtm` y después con `ga4`, en este mismo paso. Cada una abre el navegador y la persona autoriza. Avísale que use la misma cuenta de Google en las dos y que esa cuenta necesita acceso al contenedor y a la propiedad de GA4. Si prefiere dejar GA4 para después, dile qué no va a funcionar hasta conectarlo: `/gtm-tracking:health`, la llegada de eventos en la auditoría y los datos de GA4 al corregir.
3. **Notas.** Llama a `gtm_set_notes_folder` sin carpeta para ver las opciones. La persona elige, de preferencia una carpeta de Google Drive para tenerla en todos sus equipos. Ahí se guardan las propiedades, Knowledge y los informes, en archivos de texto.
4. **Propiedad.** Muestra los contenedores web de `gtm_list_accounts` que no estén registrados y deja elegir. Pide solo lo que falte: un nombre corto, el cliente y la dirección del sitio. Regístrala con `gtm_register_property`, con los ID que devolvió la herramienta.
5. **Roles y estilo.** Pide de 1 a 6 páginas representativas, o usa la dirección del sitio, y llama a `gtm_detect_container_roles`. Explica la sugerencia en una frase y confirma con `gtm_confirm_container_roles`, que abre un diálogo. Propón el estilo según lo que ya usa el contenedor.
6. **GA4.** Muestra las propiedades de GA4 disponibles y vincula la elegida con `gtm_link_ga4`. Pide el ID de medición (G-…) del flujo web, que está en GA4, en Administrar, Flujos de datos. Si `warnings` dice que el contenedor envía a otro ID, no sigas hasta aclararlo.
7. **Monitoreo.** Si ya hay eventos publicados, pregunta cuáles quiere vigilar y agrégalos con `gtm_set_monitored_events`. Son los pocos que importan, no todo el catálogo.
8. **Plataformas.** Con `gtm_suggest_platforms` ves las que reconoce en lo publicado. Pregunta si falta alguna. Conecta con `gtm_connect_platform` solo las que la persona quiera.
9. **SDK.** Opcional, y solo en propiedades constructoras. Pregunta siempre cuál usar. Mira abajo.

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
| `other-version` | Ofrecer la actualización con `gtm_update_tracking_sdk` |
| `other-origin` | Carga desde otra dirección. Preguntar si la conserva o si pasa a jsDelivr con `gtm_migrate_tracking_sdk`, que pide confirmación |
| `duplicated` | Hay más de uno. Mostrar los de `duplicates`, preguntar cuál queda y pausar el resto con `gtm_pause_tag`. Uno ajeno se adopta antes con `gtm_adopt_entity` |

- Después de instalar, actualizar o migrar el del plugin, compruébalo con `gtm_check_tracking_sdk`.
- El cambio llega al sitio cuando se publica la versión. Hasta entonces sigue funcionando lo publicado. Publicar es de `/gtm-tracking:publish`: no publiques ni reviertas por otro medio.
- Si migra, la dirección de antes tiene que seguir en línea hasta que todos los sitios estén migrados, publicados y comprobados. Dilo antes de que la persona la apague.
- Si el SDK todavía no se puede instalar, cuenta el motivo que da la herramienta y ofrece el estilo nativo.

## Otros pedidos

- Cambiar la dirección, la descripción o los estilos: `gtm_update_property`. Cambiar el nombre: `gtm_rename_property`.
- Quitar una propiedad: `gtm_remove_property`. El contenedor no cambia. Usa `forget` solo si pide borrar también su ficha y sus pruebas: la persona lo confirma en un diálogo.
- Desconectar Google: `gtm_disconnect`. Explica también cómo quitar el permiso desde la cuenta de Google.

## Al terminar

Di qué quedó listo y qué falta, y sugiere un solo paso. Con una propiedad que ya tenía tags, `/gtm-tracking:client-context`, para seguir el estilo del cliente. Con una vacía, `/gtm-tracking:manage`.
