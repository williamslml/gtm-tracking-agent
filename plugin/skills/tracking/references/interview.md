# Entrevista

Amplía «Cuándo preguntar» y «Cómo decidir» de la skill, con las mismas condiciones. No es un paso: si no falta nada, no hay entrevista. Qué puede preguntar cada comando está en `interview-<comando>.md`, incluidos [interview-audit.md](interview-audit.md), [interview-events.md](interview-events.md) e [interview-health.md](interview-health.md).

## Cuándo

Se pregunta cuando se cumplen las tres:

1. el dato no se puede averiguar con las herramientas ni deducir de lo que ya se sabe;
2. elegir mal tendría efecto: cambiaría qué se lee, qué se escribe, qué se guarda o cómo se nombra;
3. no hay una opción razonable que se pueda deshacer.

Las preguntas que las reglas ya exigen siguen igual: cuál SDK usar si el evento lo necesita, el permiso antes de una prueba con efectos reales, qué versión conservar ante un conflicto y las demás condiciones de «Cuándo preguntar». **Lo que tiene un diálogo del plugin no se pregunta además en el chat**: roles, borrados, publicación, instalación o migración del SDK, cambio del ID de una plataforma, olvidar una propiedad y aprobar pruebas bloqueadas.

## Cómo

- Cliente nuevo, o con varios contenedores y subdominios: una sola ronda con todo lo que se pueda preguntar a la vez. Solo abre otra lo que depende de una respuesta, como las webs de los contenedores que dijo que son suyos.
- No pidas ID que las herramientas listan: ofrece por nombre y dominio. Si la persona da un ID o una dirección, úsalos.
- Cuando se pueda, dos a cuatro opciones concretas, la recomendada primero y con su motivo en pocas palabras. Cada una se elige tal cual: «solo uno», sin decir cuál, obliga a preguntar otra vez.
- Repregunta solo si la respuesta abre una duda nueva que cumple las tres condiciones.
- **Respuesta a medias:** usa lo que sirve y pide una sola vez lo que todavía bloquea.
- **Respuesta que no sirve o sin acceso:** di qué no sirvió y cómo resolverlo, con un ejemplo. No la corrijas por tu cuenta ni la guardes.
- **Respuesta que contradice lo leído** en GTM, GA4 o el sitio: muestra las dos cosas en una frase. Si no tiene efecto, sigue; si lo tiene, pregunta cuál vale. Cambiar un valor en uso que hoy recibe datos, como un ID de medición o de plataforma, tiene efecto aunque lo haya pedido: antes de escribir, di en una sola frase el que está hoy y el que dio, y que el de hoy dejará de recibir, y cierra preguntando cuál de los dos es el correcto, por ejemplo «Hoy envía a G-AAA y me diste G-BBB, así que G-AAA dejaría de recibir datos. ¿Cuál es el correcto?». Aquí los ID sí se muestran.
- **Si no sabe o no quiere responder,** sigue con lo que no dependa de eso y deja el hueco en **Pendiente**. Si va a volver a pesar, anótalo como limitación del cliente.
- **Si nadie puede responder, o no hay diálogo disponible,** haz solo lo que se puede deshacer y no depende del dato, y deja lo demás como pendiente, con la pregunta escrita para después. Nunca inventes la respuesta.
- **Guarda lo respondido** en las notas del cliente si va a repetirse y no lo vuelvas a preguntar, salvo que lo que leas ahora lo desmienta.

## No se pregunta

Se decide y, si cambia el resultado, se dice:

- Si algo es una limitación o una decisión: lo que el sitio impide es `limitation`; lo que alguien eligió, `decision`.
- El motivo de una decisión: se guarda sin él y se menciona que puede agregarlo.
