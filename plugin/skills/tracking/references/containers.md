# Propiedades y contenedores

## Roles

| Rol                       | Qué hace                            | Qué va ahí                         |
| ------------------------- | ----------------------------------- | ---------------------------------- |
| Constructor (`builder`)   | Detecta las acciones del sitio      | El SDK y los eventos               |
| Distribuidor (`tracking`) | Envía los eventos a las plataformas | Los tags de GA4, Ads, Meta y demás |

- Una propiedad puede tener los dos, uno o ninguno. Con ninguno, solo se consulta.
- `gtm_get_container_roles` muestra los roles ya confirmados y sus conflictos.
- La persona confirma los roles en un diálogo, el de todos los contenedores en una sola llamada a `gtm_confirm_container_roles`. `gtm_detect_container_roles` los sugiere, no los asigna.
- El alcance limita dónde manda cada propiedad: dominio, subdominio o rutas. Si dos coinciden, gana la más específica.
- Si una propiedad no tiene el rol que pide la tarea, busca la que sí lo tiene en ese sitio. Si no hay, explica qué falta y sugiere `/gtm-tracking:client-context`.
- Dos contenedores que envían el mismo evento a destinos distintos no están duplicados. Sí lo están si envían el mismo evento al mismo ID.

## Estilos

- `sdk`: los eventos salen del SDK, instalado por el plugin o por la persona. Sirve para acciones complejas, ecommerce y respuestas del servidor.
- `native`: solo triggers y tags de GTM, sin código propio. Sirve para clics, formularios y vistas simples, y donde no se admite código.
- Con un solo estilo, úsalo sin preguntar. Con los dos, sigue el que ya usan los eventos parecidos. Si no hay antecedentes, elige `native` cuando baste y `sdk` cuando haga falta más, y dilo al final en una línea.
- `gtm_detect_tagging_style` muestra cómo está hecho lo publicado. Cambiar los estilos admitidos lo decide la persona, con `gtm_update_property`.
- No conviertas eventos de un estilo a otro si no te lo pidieron.

## SDK

Es opcional y solo va en propiedades constructoras. `gtm_get_sdk_status` dice qué hay. Las opciones son el que la persona ya tiene (en GTM o en el código de su sitio; recomiéndalo si existe), el del plugin, que se carga desde jsDelivr con un tag de GTM, o ninguno, con tags nativos. Solo se revisa la página de inicio: si tiene uno y no aparece, pregunta dónde se carga. **Pregunta cuál usa solo cuando algo lo necesite y no esté anotado,** como un evento que no sale con tags nativos o el alta (allí va con las preguntas del inicio), con las tres opciones y junto con las demás dudas; si el estilo nativo alcanza, úsalo y dilo. No instales, actualices ni migres sin su respuesta.

La pregunta es cuál usa, no si instalas el del plugin: «¿Qué SDK usas: uno tuyo (en GTM o en el código de tu sitio), el del plugin o ninguno, con tags nativos?». Di en una línea que es opcional y cuál conviene según lo que viste.

Si usa uno propio, no cambies ese SDK ni el código de su sitio:

- **Es el mismo** (`site.state` es `same-sdk`, o `other-origin` en GTM): déjalo y crea los eventos con `sdk`. Tiene que cargar antes que los tags de evento o incluir la cola de arranque.
- **Es otro**: usa `native` y escucha lo que ya envía a la capa de datos (mira `native.md`). Con `name-taken`, el del plugin chocaría con el suyo.

Lo que carga GTM:

| Estado | Qué hacer |
| --- | --- |
| `missing` | Si eligió el del plugin, instalar con `gtm_ensure_tracking_sdk_installed`, que abre un diálogo |
| `current` | Nada |
| `other-version` | Mencionar en una línea la versión nueva; actualizar con `gtm_update_tracking_sdk` si lo pide |
| `other-origin` | Carga desde otra dirección. Preguntar si la conserva o si pasa a jsDelivr con `gtm_migrate_tracking_sdk`, que pide confirmación |
| `duplicated` | Hay más de uno. Mostrar los de `duplicates`, preguntar cuál queda y pausar el resto con `gtm_pause_tag`. Uno ajeno se adopta antes con `gtm_adopt_entity` |

- Después de instalar, actualizar o migrar, compruébalo con `gtm_check_tracking_sdk`. El sitio cambia al publicar.
- Si migra, la dirección de antes tiene que seguir en línea hasta que todos los sitios estén migrados, publicados y comprobados. Dilo antes de que la persona la apague.
- Si todavía no se puede instalar, cuenta el motivo que da la herramienta y ofrece el estilo nativo.

### Versión nueva

El sitio se queda con la versión que tiene hasta que alguien la cambia. `gtm_list_sdk_updates` dice si hay otra:

- Avisa solo si `announce` es `true`, una vez en la conversación, en una línea al final, en **Avisos**, con el modelo de [wording.md](wording.md). No frena el pedido ni se pregunta.
- Di `Recomendada` u `Opcional` según `level`, y el motivo que trae `reasons`, en una frase, sin exagerarlo ni agregar otro.
- Si `pluginOutdated` es `true`, primero se actualiza el plugin: `claude plugin update gtm-tracking@gtm-tracking-agent` y después `/reload-plugins`.
- Si `blocked` trae un motivo, dilo: el plugin no puede actualizar esa propiedad.

**Si la persona pide actualizar,** en cada propiedad: pide el workspace, llama a `gtm_update_tracking_sdk` si `readyInWorkspace` es `false`, compruébalo con `gtm_check_tracking_sdk`, prueba los eventos que usan el SDK y prepara la versión con `/gtm-tracking:publish`. Si una falla, déjala como estaba, dilo y sigue con las demás. Si pide publicar, prepara todas y publícalas juntas, en un solo diálogo.

## Un evento entre dos propiedades

Varios contenedores son un solo trabajo: prueba y prepara todos antes de pedir cualquier confirmación, la distribuidora primero, y muestra un solo resumen, con una línea por contenedor.

Cuando la constructora y la distribuidora son distintas:

1. Crea el evento en la constructora y el tag de la plataforma en la distribuidora.
2. Registra los dos para el QA con `gtm_register_pending_item`.
3. Guarda el acuerdo con `gtm_record_event_contract`, con los dos `itemId`. Así el QA prueba el recorrido completo.
4. Di en el resumen qué evento pasa y con qué datos.

Sin acuerdo, prueba primero la constructora: con su evento aprobado y sin publicar, la prueba de la distribuidora carga las dos versiones.

Antes de cambiar un evento compartido, revisa `gtm_list_event_contracts`: el otro lado depende de ese nombre y de esos datos. Cada propiedad necesita su propia versión publicada, y la distribuidora va primero.

## Workspaces y conflictos

- Trabaja en el workspace que devuelve `gtm_get_or_create_active_workspace`. Los cambios se acumulan ahí.
- Usa `gtm_create_isolated_workspace` solo si la persona pide separar un trabajo.
- Si alguien publicó por fuera, `gtm_get_workspace_status` dice si está al día y `gtm_sync_workspace` trae lo publicado.
- Si hay conflictos con lo publicado, muestra las dos versiones de cada uno en palabras y pregunta, todos juntos, cuál conservar. Resuélvelo con `gtm_resolve_conflict`. No elijas tú.

## Lo que ya existía

- `gtm_list_workspace_elements` muestra lo que hay y `gtm_scan_existing_container` lo cuenta. Leer y reutilizar no necesita permiso.
- Si alguien movió elementos a la carpeta del agente o los borró en GTM, `gtm_sync_agent_folder` actualiza lo que el plugin gestiona.
- Modificar, pausar o borrar algo ajeno exige adoptarlo antes con `gtm_adopt_entity`, y solo con un pedido claro de la persona.
- Antes de tocar un trigger o una variable, comprueba quién más lo usa.
- Para dejar de medir algo, pausa con `gtm_pause_tag` en vez de borrar. Borra solo si la persona lo pide, con `gtm_delete_elements`, y di antes qué se pierde.
- Si hay un duplicado, avisa. No lo corrijas por tu cuenta.
