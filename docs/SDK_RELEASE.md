# Publicar el SDK

Los sitios cargan el SDK desde jsDelivr, que sirve los archivos de este repositorio público. No hay servidor propio ni cuentas adicionales.

```text
https://cdn.jsdelivr.net/gh/williamslml/gtm-tracking-agent@<commit>/sdk/releases/<versión>/tracking-sdk.min.js
```

El commit completo fija el archivo: una rama o una etiqueta se pueden mover. La huella SRI hace que el navegador rechace cualquier otro contenido.

## Construir

| Orden | Qué hace |
| --- | --- |
| `node sdk/build.cjs` | Construye y valida la fuente. Con la última versión publicada escribe `server/src/config/sdk-release.json` (commit, versión, huella y tamaño) y el código de instalación de `sdk/README.md`. |
| `--check` | Hace las mismas comprobaciones sin escribir. |
| `--release` | Comprueba además que el commit publicado contenga ese mismo archivo. |
| `--release-file` | Escribe `sdk/releases/<versión>/` de la versión pendiente. Solo lo usa quien publica. |

La misma fuente da siempre los mismos bytes. La construcción falla si el archivo crece más de 10 % sobre `sizeLimits` o si el publicado no coincide con la huella de `sdk/release.json`.

## Preparar una versión

Cambia `sdk/tracking-sdk.js`, sube `__trackingSdkVersion` según semver y escribe su novedad en `pending`, dentro de `sdk/changelog.json`. Mientras esté pendiente, el plugin instala, prueba y anuncia la última publicada, y ningún aviso menciona la nueva.

## Publicar una versión

La persona aprueba la versión antes de subirla. Son dos commits, porque el segundo necesita el identificador del primero:

1. Ejecuta `node sdk/build.cjs --release-file` y las pruebas. Haz el commit con el archivo nuevo de `sdk/releases/`.
2. En `sdk/release.json`, escribe en `published` la versión, el commit completo del paso anterior y la huella que mostró la orden. En `sdk/changelog.json`, pasa la novedad de `pending` al comienzo de `versions` y quita `pending`. Ejecuta `npm run sdk:build`, `node sdk/build.cjs --check --release` y `node scripts/build-plugin.mjs`. Haz el segundo commit.
3. Sube los dos juntos a `main`. Desde que el primer commit queda anotado en `published`, no se puede reescribir: ni squash, ni rebase, ni enmienda, tampoco al integrar la rama. Cambiaría el identificador y la dirección dejaría de existir. Integra con un merge normal, o prepara estos dos pasos ya sobre `main` actualizada.
4. Comprueba que la dirección responda. El plugin también descarga el archivo y compara la huella antes de instalarlo.
5. Anúnciala en GitHub. `node scripts/announce-sdk.mjs` muestra el texto y `--publish` crea el release. También lo aprueba la persona.

En `sdk/changelog.json`, `level` es `recommended` si la versión corrige algo que puede hacer perder o alterar eventos, y `optional` si solo agrega funciones. `note` es una frase para quien no conoce el código: qué gana el sitio. El aviso de la vista previa tarda hasta 12 horas en ver una versión nueva, porque jsDelivr guarda la lista ese tiempo.

Publicar **no cambia ningún sitio**: cada uno sigue con el commit exacto que tiene su tag. Al actualizar el plugin, cada persona pasa sus propiedades a la versión nueva con `gtm_update_tracking_sdk`, la comprueba y publica en GTM.

En `sdk/releases/` hace falta solo la última versión: las anteriores se siguen sirviendo por su commit. El de la 2.4.0 y las previas lo conserva la etiqueta `historial-original`: no la borres, y mantén público el repositorio: jsDelivr guarda una copia de lo que ya sirvió, pero no puede leer versiones nuevas de un repositorio privado.

## Migrar un sitio que carga el SDK desde otra dirección

Un sitio puede cargar este SDK desde un servidor propio. El plugin lo reconoce y no lo cambia al instalar ni al actualizar. Pasarlo a jsDelivr es opcional y lo decide la persona.

Por cada propiedad:

1. `gtm_get_sdk_status` muestra `other-origin`.
2. `gtm_migrate_tracking_sdk` cambia la dirección en el workspace, después de que la persona confirma.
3. `gtm_check_tracking_sdk` lo prueba en el sitio. Si la política de contenido lo bloquea, agrega `https://cdn.jsdelivr.net` a `script-src`.
4. Prueba los eventos del SDK, prepara la versión y publícala en GTM.
5. Repite `gtm_check_tracking_sdk` sobre lo publicado.

**Deja encendido ese servidor hasta que todos los sitios estén migrados y revisados.** Considera también los sitios que cargan el SDK fuera de GTM y las versiones a las que podrías revertir. El plugin no apaga ni borra servidores.
