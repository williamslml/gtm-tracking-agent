# Desarrollo

## Preparar

Windows, Node 22 o posterior y Edge o Chrome.

```bash
npm install
npm run sdk:build
node scripts/build-plugin.mjs
```

Para probar el plugin sin instalarlo, desde la raíz:

```bash
claude --plugin-dir ./plugin
```

Después de un cambio, empaqueta otra vez y ejecuta `/reload-plugins`. Usa una carpeta de datos aparte y un contenedor de prueba.

## Órdenes

| Orden | Qué hace |
| --- | --- |
| `npm run typecheck --workspace=server` | Comprueba los tipos. |
| `npm run lint --workspace=server` | ESLint. |
| `npm run test --workspace=server` | Pruebas ([TESTING](TESTING.md)). |
| `node scripts/build-plugin.mjs` | Empaqueta el servidor en `plugin/server/`. Con `--check`, falla si no coincide con el código. |
| `node scripts/generate-references.mjs` | Escribe las referencias de la skill que salen del código y la de configuración de eventos, que sale de `sdk/CONFIGURATION.md`. Admite `--check`. |
| `npm run sdk:build` | Construye el SDK y su manifiesto. `node sdk/build.cjs --check` solo compara. |
| `node scripts/announce-sdk.mjs` | Muestra el anuncio de la versión publicada del SDK. Con `--publish`, crea el release en GitHub. |
| `claude plugin validate ./plugin --strict` | Valida el manifiesto, los hooks y las skills. |

`plugin/server/` y las referencias generadas se versionan: van en el mismo commit que el código que las cambia.

## Agregar una herramienta

1. Escribe la firma en [API.md](API.md).
2. Pon la lógica en su módulo y regístrala en `server/src/mcp/register/`.
3. Declara `access`: `read`, `local`, `write` o `delete`. De ahí salen los permisos, el turno y las confirmaciones.
4. Agrega la prueba y empaqueta.

El procedimiento completo está en la skill [`add-mcp-tool`](../.claude/skills/add-mcp-tool/SKILL.md).

## Variables de entorno

Ninguna es obligatoria.

| Variable | Para qué sirve | Por defecto |
| --- | --- | --- |
| `GTM_AGENT_DATA_DIR` | Carpeta de datos. La define el plugin | `~/.gtm-tracking-agent` |
| `GTM_AGENT_LOG_LEVEL` | Nivel de registro | `warn` |
| `GTM_AGENT_STAPE_CONCURRENCY` | Llamadas simultáneas a Stape, de 1 a 8 | `4` |
| `STAPE_GTM_URL`, `STAPE_GA4_URL` | Otra dirección de los servidores de Stape, solo `https` | Las de Stape |
| `PLAYWRIGHT_HEADLESS` | Con `false`, muestra el navegador |  |
| `QA_TARGET_TIMEOUT_MS` | Espera del evento | `5000` |
| `QA_NETWORK_MATCH_TIMEOUT_MS` | Espera del envío | `10000` |
| `QA_TRACKING_GRACE_MS` | Espera final para envíos tardíos | `1500` |
| `QA_NAV_DELAY_MS` | Retraso de la navegación tras un clic | `1500` |
| `QA_JS_HOOKS` | Con `false`, no lee las llamadas JavaScript de las plataformas |  |

## Registros

La salida estándar lleva solo el protocolo MCP: un `console.log` lo rompe. Todo registro usa `lib/logger.ts`, que escribe JSON en la salida de errores y oculta secretos. No registres tokens, códigos, cuerpos de respuestas ni datos de clientes.

## Publicar una versión del plugin

1. Sube `version` en `plugin/.claude-plugin/plugin.json`. Sin ese cambio, nadie recibe la actualización.
2. Empaqueta: el servidor incluye esa versión.
3. Pasa las comprobaciones de la tabla.
4. Sube el cambio a `main`, que es de donde instala el marketplace.

El SDK tiene su propio proceso: [SDK_RELEASE](SDK_RELEASE.md).

## Commits

Uno por cambio, en `main`, con un mensaje que diga qué cambia. Sin firmas de herramientas ni números de versión.
