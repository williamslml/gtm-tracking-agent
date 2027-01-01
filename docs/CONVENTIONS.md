# Convenciones

## Idioma

Todo lo que lee una persona va en español latinoamericano neutro, sin voseo, con frases cortas. Sin etiquetas del tipo «Título - Subtítulo».

## Glosario

Un término por concepto.

| Término | Qué es | No usar |
| --- | --- | --- |
| **propiedad** | Un contenedor de GTM registrado en el plugin | proyecto |
| **contenedor** | El contenedor en GTM | container |
| **propiedad de GA4** | Siempre con «de GA4» | propiedad de Analytics |
| **tag**, **trigger**, **variable** | Entidades de GTM, en masculino las dos primeras. «Etiqueta de Google» solo como nombre del producto | etiqueta, activador, disparador |
| **workspace**, **versión** | Entidades de GTM | espacio de trabajo |
| **capa de datos** | `dataLayer`, que se nombra así solo como código |  |
| **medir** | Lo que hace un tag | trackear |
| **seguimiento** | Lo que queda armado para medir algo | tracking |
| **evento** | Lo que se mide | hit |
| **plataforma** | A quién se envían los eventos: GA4, Meta, TikTok… | partner |
| **destino** | El ID concreto dentro de una plataforma |  |
| **constructor** | Rol que genera los eventos (`builder` en código) | emisor |
| **distribuidor** | Rol que los envía a las plataformas (`tracking` en código) | hub, receptor |
| **no gestionado** | Lo que existe en GTM y el plugin solo lee | externo |
| **alcance** | Dominio, subdominio o rutas donde aplica | scope |
| **estilo de etiquetado** | SDK, nativo o los dos | modo |
| **Knowledge** | Nombres y descripciones comunes. No se traduce | glosario |
| **QA**, **probar**, **validar** | La prueba en el navegador | testear |
| **enlace**, **correo** | De la página y de la persona | link, email |
| **publicar**, **revertir** | Llevar una versión al sitio, o volver a una anterior. Siempre lo confirma la persona | deployar, rollback |
| **corregir** | Resolver lo que falla en un evento publicado | reparar, arreglar |
| **conectar**, **desconectar** | Un servicio o una plataforma | vincular, salvo GA4 con una propiedad |

Los nombres de herramientas y parámetros se escriben como código y no se traducen.

## Estados

| Dónde | Estados |
| --- | --- |
| Catálogo | Estado: Pendiente, Activo, Pausado, Eliminado. Salud: Correcto, Degradado, Fallido, Sin datos ([significado](ARCHITECTURE.md#10-catálogo)) |
| Pendientes | Sin probar, Aprobado, Con un problema por revisar, No se pudo comprobar, Rechazado |

## Mensajes

- **Error:** qué pasó y qué hacer, en una o dos frases. «El acceso venció. Vuelve a conectar con gtm_connect.»
- **Reintento:** «Inténtalo nuevamente.»
- **Vacío:** «Todavía no hay …».
- **Éxito:** el hecho, sin «exitosamente» ni «correctamente».
- **Sin comprobar:** se dice. Nunca se presenta como si estuviera bien.
- **Confirmación:** la propiedad, qué va a cambiar y qué no. Empieza por la pregunta, sigue con una línea por dato (`Etiqueta: valor`), solo los que tienen algo, y usa valores de dos palabras como máximo. Sin listas de nombres, salvo al publicar y al borrar: al publicar, hasta 5 nombres por línea (20 en los destinos nuevos) y «y N más», salvo lo que deja de medir, que va completo; al borrar, la lista completa.

## Respuestas

Las skills guían la conversación. El detalle está en `tracking/SKILL.md` y los modelos en `references/wording.md`.

- **Sin plan que aprobar.** El pedido autoriza lo que se puede deshacer. Se pregunta solo lo que no se deduce, según «Cuándo preguntar»; todas las preguntas van en un solo mensaje, después de hacer lo que no depende de las respuestas. Lo opcional se menciona en una línea. Al medir un sitio sin decir rutas ni qué medir, se preguntan las rutas una vez y se propone antes de crear.
- **Conversación** igual en todos los comandos: la primera línea dice el resultado, sin IDs ni nombres de herramientas, y si algo se corta o se cancela se cuenta qué quedó. El criterio está en «Cómo seguir».
- **Bloques** con título de una palabra, en este orden y solo los que tengan algo: Cambios, Pruebas, Hallazgos, Avisos, Riesgos, Pendiente, Siguiente.
- **Cierre** con una sola recomendación en Siguiente o una sola pregunta, nunca las dos.

## Nombres en el código

| Elemento              | Forma                                                          | Ejemplo                |
| --------------------- | -------------------------------------------------------------- | ---------------------- |
| Herramientas MCP      | `gtm_` o `browser_` y `snake_case`, iguales a [API.md](API.md) | `gtm_create_tag`       |
| Variables y funciones | `camelCase`                                                    | `workspaceId`          |
| Tipos y clases        | `PascalCase`                                                   | `GtmClient`            |
| Constantes de módulo  | `SCREAMING_SNAKE_CASE`                                         | `QA_VERSION_PREFIX`    |
| Archivos              | `kebab-case`                                                   | `route-interceptor.ts` |
| Variables de entorno  | `GTM_AGENT_*`; las de una prueba, `QA_*`                       | `GTM_AGENT_DATA_DIR`   |

- El nombre del producto sale de `APP_NAME`. No se escribe a mano en el código ni se usa para formar identificadores.
- Un nombre dice qué hace la pieza, no con qué está hecha. La marca de un proveedor solo aparece en el módulo que lo implementa (`stape/`).

## Código

- Imports relativos con extensión `.js`.
- Un módulo por responsabilidad. La lógica que decide va en funciones puras.
- `async`/`await`; sin promesas sueltas. `Promise.all` para lo independiente.
- Los errores que verá una persona son `AppError` con código (`lib/errors.ts`). Nada de errores crudos de una API.
- Comentarios solo para un porqué que el código no muestra. Sin fechas, fases ni historia.
- Prettier: comillas simples y 120 columnas.
