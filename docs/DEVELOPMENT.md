# Desarrollo

## Preparar

Windows, Node 22.13 o posterior y Edge o Chrome. Para usar el plugin alcanza con Node 22.1: las pruebas piden más.

```bash
npm ci
npm run check
```

Para probar el plugin sin instalarlo, desde la raíz:

```bash
claude --plugin-dir ./plugin
```

Después de un cambio, empaqueta otra vez y ejecuta `/reload-plugins`. Usa una carpeta de datos aparte y un contenedor de prueba.

## Órdenes

| Orden | Qué hace |
| --- | --- |
| `npm run check` | Lo generado al día, los `.md`, que suba la versión si cambió `plugin/`, el formato, los tipos, ESLint y las pruebas. |
| `npm run typecheck` | Tipos del servidor, los scripts, el hook y la construcción del SDK. |
| `npm run lint` | ESLint en todo el repositorio. |
| `npm run test` | Pruebas ([TESTING](TESTING.md)). |
| `npm run eval` | Prueba las skills con Claude, con `scripts/eval-skills.mjs` ([TESTING](TESTING.md#pruebas-de-las-skills)). |
| `npm run build` | Escribe las referencias generadas y empaqueta el servidor. |
| `node scripts/check-server.mjs` | Arranca el servidor empaquetado y lista sus herramientas. |
| `npm run check:docs` | Revisa enlaces, anclas, encabezados, bloques y frontmatter de los `.md`, con `scripts/check-markdown.mjs`. |
| `node scripts/build-plugin.mjs` | Empaqueta el servidor en `plugin/server/`. Con `--check`, falla si no coincide con el código. |
| `node scripts/generate-references.mjs` | Escribe las referencias de la skill que salen del código y la de configuración de eventos, que sale de `sdk/CONFIGURATION.md`. Admite `--check`. |
| `npm run sdk:build` | Construye el SDK y su manifiesto. `node sdk/build.cjs --check` solo compara. Con `--release-file`, escribe los archivos de la versión que se va a publicar. |
| `node scripts/check-version.mjs` | Falla si cambió `plugin/` (sin contar las evals) y `version` de `plugin.json` no subió respecto de la principal. Usa el git local, sin red; sin la principal o sin historial avisa y sigue, y con `--require` falla. |
| `node scripts/announce-sdk.mjs` | Muestra el anuncio de la versión publicada del SDK. Con `--publish`, crea el release en GitHub. |
| `claude plugin validate ./plugin --strict` | Valida el manifiesto, los hooks y las skills. Con `.` en lugar de `./plugin`, el marketplace. |

`plugin/server/` y las referencias generadas se versionan: van en el mismo commit que el código que las cambia.

GitHub Actions corre `npm run check` en cada solicitud de cambios (`.github/workflows/check.yml`) y además revisa las dependencias (`npm ls --all`, `npm audit`) y el plugin (`claude plugin validate`), que `check` no incluye. La versión se compara de verdad en el trabajo que trae el historial completo.

## Agregar una herramienta

1. Escribe la firma en [API.md](API.md).
2. Pon la lógica en su módulo y regístrala en `server/src/mcp/register/`.
3. Declara `access`: `read`, `local`, `write` o `delete`. De ahí salen los permisos, el turno y las confirmaciones.
4. Nómbrala en la skill que la usa, con cuándo usarla: ninguna herramienta queda sin usar.
5. Agrega la prueba, empaqueta (`npm run build`) y pasa `npm run check`.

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
| `QA_LOAD_SETTLE_MS` | Tiempo mínimo desde la carga hasta la primera acción | `3000` |
| `QA_TRACKING_GRACE_MS` | Espera final para envíos tardíos | `1500` |
| `QA_NAV_DELAY_MS` | Retraso de la navegación tras un clic | `1500` |
| `QA_PAGE_HANG_MS` | Tiempo sin respuesta tras el que se cierra una página | `45000` |
| `QA_JS_HOOKS` | Con `false`, no lee las llamadas JavaScript de las plataformas |  |

## Registros

La salida estándar lleva solo el protocolo MCP: un `console.log` lo rompe. Todo registro usa `lib/logger.ts`, que escribe JSON en la salida de errores y oculta secretos. No registres tokens, códigos, cuerpos de respuestas ni datos de clientes.

## Publicar una versión del plugin

1. Sube `version` en `plugin/.claude-plugin/plugin.json`. Sin ese cambio, nadie recibe la actualización: `npm run check` falla si cambió `plugin/` y no subió.
2. Empaqueta: el servidor incluye esa versión.
3. Pasa `npm run check` y las dos validaciones.
4. Integra el cambio en `main`, que es de donde instala el marketplace, cuando la persona lo confirme.

El SDK tiene su propio proceso: [SDK_RELEASE](SDK_RELEASE.md).

## Ramas y commits

Cada trabajo va en su rama, con un commit por cambio y un mensaje que diga qué cambia. Sin firmas de herramientas ni números de versión. No se integra en `main` sin que la persona lo confirme.
