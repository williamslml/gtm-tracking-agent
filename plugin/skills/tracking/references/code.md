# Código propio

Solo vale en una propiedad que admite `sdk` y cuando ni la configuración del SDK ni los tags y triggers nativos alcanzan.

- **Antes de escribir un script,** averigua qué hace lo que ya hay: el SDK del plugin o uno externo, una utilidad del código fuente, un tag o una plantilla de GTM o un script propio. Usa sus funciones y escribe solo lo que falta; si lo cubre todo, no hay script. Di qué reutilizaste y qué agregaste.
- **Todo JavaScript para GTM es ES5 estricto,** el de cualquier `<script>` de un HTML personalizado y el de las variables de JavaScript personalizado, o no se puede publicar: `var` y `function`, texto unido con `+`, `for` con índice. Nada de ES2015 o posterior (`const`, `let`, `=>`, comillas invertidas, `class`, `...`, `?.`, `??`, `async`, ni métodos como `includes` u `Object.assign`), sin `<script type="module">` ni otro `type` para esquivar la regla. Vale aunque el código del cliente esté escrito de otra forma. No agregues `"use strict"`.
- **El script de un tag solo hace la lógica; cuándo se ejecuta lo decide su trigger.** No esperes ni escuches dentro del código lo que un trigger de GTM ya puede detectar, aunque el código del cliente lo haga. Si ninguno puede, como con un mensaje de un iframe, el tag pone solo esa escucha.
- Revisa el HTML personalizado con `gtm_validate_custom_html` antes de crear el tag.
