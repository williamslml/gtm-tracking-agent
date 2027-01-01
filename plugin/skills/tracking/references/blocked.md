# Cuando el QA no pudo comprobarlo

Lo más común es que el sitio haya bloqueado la prueba.

También queda en `manual_required` si el sitio carga GTM desde su propio dominio: la vista previa automática no se aplica y se habría probado lo publicado. Comprueba primero que la página tenga ese contenedor.

Si el motivo empieza con «Sin comprobar», la página llamó al píxel, pero no se vio salir el envío. No es un bloqueo ni un fallo confirmado: que la persona lo mire en la vista previa. Si sale, se aprueba a mano; si no sale, revisa el tag y vuelve a probar.

Un error «No se puede confirmar quién envió el evento» también deja `manual_required`, pero no es un bloqueo: revisa el `id` y el `eventConfig` contra el tag, y la versión del SDK del sitio. No lo apruebes a mano sin ver en la vista previa que disparó ese tag.

No insistas, no cambies de navegador ni intentes evitar el bloqueo. Tampoco resuelvas un CAPTCHA.

**Si bloquea al buscar el elemento**, pide una dirección de pruebas sin protección o que la persona copie el HTML del elemento desde su navegador. Un selector sacado de ahí queda sin comprobar, y hay que decirlo.

**Si bloquea el QA**, la persona lo comprueba con la vista previa de GTM. Dale estos pasos con los nombres reales:

1. Abrir el contenedor en Google Tag Manager y entrar a **Versiones**.
2. Abrir la versión `agent-qa-…` que creó la prueba y elegir **Vista previa** en su menú. No elegir Publicar.
3. Escribir la dirección de la página y conectar.
4. Hacer la acción en el sitio.
5. Volver a Tag Assistant y revisar que el tag figure entre los activados, una sola vez y con sus datos.

La vista previa sí envía datos a las plataformas. Avísalo antes si la acción es una compra o un registro.

Cuando la persona diga que lo vio funcionar, llama a `gtm_approve_blocked_qa` con todos los que comprobó de esa propiedad en `itemIds`, de a 20 como mucho (si son más, en lotes). Se abre un diálogo por llamada, con cada prueba, donde ella escribe qué comprobó. No llames a esa herramienta por tu cuenta ni la uses para una prueba que falló: es solo para lo que no se pudo comprobar.
