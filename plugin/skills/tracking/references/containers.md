# Propiedades y contenedores

## Roles

| Rol | Qué hace | Qué va ahí |
|---|---|---|
| Constructor (`builder`) | Detecta las acciones del sitio | El SDK y los eventos |
| Distribuidor (`tracking`) | Envía los eventos a las plataformas | Los tags de GA4, Ads, Meta y demás |

- Una propiedad puede tener los dos, uno o ninguno. Con ninguno, solo se consulta.
- La persona confirma los roles en un diálogo, el de todos los contenedores en una sola llamada a `gtm_confirm_container_roles`. `gtm_detect_container_roles` los sugiere, no los asigna.
- El alcance limita dónde manda cada propiedad: dominio, subdominio o rutas. Si dos coinciden, gana la más específica.
- Si una propiedad no tiene el rol que pide la tarea, busca la que sí lo tiene en ese sitio. Si no hay, explica qué falta y sugiere `setup`.
- Dos contenedores que envían el mismo evento a destinos distintos no están duplicados. Sí lo están si envían el mismo evento al mismo ID.

## Estilos

- `sdk`: los eventos salen del SDK, instalado por el plugin o por la persona. Sirve para acciones complejas, ecommerce y respuestas del servidor.
- `native`: solo triggers y tags de GTM, sin código propio. Sirve para clics, formularios y vistas simples, y donde no se admite código.
- Con un solo estilo, úsalo sin preguntar. Con los dos, sigue el que ya usan los eventos parecidos. Si no hay antecedentes, elige `native` cuando baste y `sdk` cuando haga falta más, y dilo en el plan.
- El SDK del plugin es opcional. Si un evento lo necesita y todavía no hay uno cargado, pregunta antes de instalarlo si la persona ya tiene uno propio en GTM o en el código de su sitio, si quiere el del plugin o si prefiere tags nativos. Una vez que hay uno en uso, no vuelvas a preguntar.
- `gtm_detect_tagging_style` muestra cómo está hecho lo publicado. Cambiar los estilos admitidos lo decide la persona, con `gtm_update_property`.
- No conviertas eventos de un estilo a otro si no te lo pidieron.

## Un evento entre dos propiedades

Cuando la constructora y la distribuidora son distintas:

1. Crea el evento en la constructora y el tag de la plataforma en la distribuidora.
2. Registra los dos para el QA con `gtm_register_pending_item`.
3. Guarda el acuerdo con `gtm_record_event_contract`, con los dos `itemId`. Así el QA prueba el recorrido completo.
4. Di en el resumen qué evento pasa y con qué datos.

Antes de cambiar un evento compartido, revisa `gtm_list_event_contracts`: el otro lado depende de ese nombre y de esos datos. Cada propiedad necesita su propia versión publicada, y la distribuidora va primero.

## Workspaces y conflictos

- Trabaja en el workspace que devuelve `gtm_get_or_create_active_workspace`. Los cambios se acumulan ahí.
- Usa `gtm_create_isolated_workspace` solo si la persona pide separar un trabajo.
- Si hay conflictos con lo publicado, muestra las dos versiones de cada uno en palabras y pregunta, todos juntos, cuál conservar. Resuélvelo con `gtm_resolve_conflict`. No elijas tú.

## Lo que ya existía

- `gtm_list_workspace_elements` muestra lo que hay y `gtm_scan_existing_container` lo cuenta. Leer y reutilizar no necesita permiso.
- Modificar, pausar o borrar algo ajeno exige adoptarlo antes con `gtm_adopt_entity`, y solo con un pedido claro de la persona.
- Antes de tocar un trigger o una variable, comprueba quién más lo usa.
- Para dejar de medir algo, pausa con `gtm_pause_tag` en vez de borrar. Borra solo si la persona lo pide, con `gtm_delete_elements`, y di antes qué se pierde.
- Si hay un duplicado, avisa. No lo corrijas por tu cuenta.
