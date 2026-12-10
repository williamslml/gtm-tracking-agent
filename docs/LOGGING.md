# LOGGING.md

Qué se registra, en qué formato y con qué nivel de detalle.

Este archivo cubre logs operacionales (errores, decisiones, tiempos). No se confunde con las tablas de auditoría de negocio de `DATABASE.md` (`publish_history`, `agent_managed_entities`) ni con la auditoría del Worker de cada espacio (`audit_events`), que persisten datos de producto.

## Reglas generales

- **Pino**: JSON estructurado en producción; `pino-pretty` solo en desarrollo (`NODE_ENV !== 'production'`); silencioso en tests (`VITEST=true` fuerza `level: 'silent'`). Ver `apps/backend/src/lib/logger.ts`.
- Cada módulo pide su logger con `childLogger('nombre.del.modulo')` (`gtm.client`, `stape`, `jobs.local`, `catalog.validation`…) para filtrar por `scope`.
- Formato: `logger.info({ propertyAlias, entityType, gtmEntityId }, 'mensaje en español')`. Objeto de contexto primero, mensaje humano después (convención de Pino).
- **Nunca se loguea**: API keys de modelos de IA (cifradas o no), el acceso guardado de Stape, la credencial de ChatGPT (`SECURITY.md` §25 y §27), contraseñas o claves derivadas, ni el `authorizationCode` de un `Environment` de GTM (equivale a un token de sesión de QA). `logger.ts` declara estas rutas en `redact` como defensa adicional, pero la regla es no pasarlas nunca como campo.
- La salida de Wrangler que se muestra al actualizar un espacio pasa por un filtro que oculta valores largos (`ARCHITECTURE.md` 2.2).

## El logger nunca escribe a stdout

`apps/backend/src/mcp/server.ts` habla el protocolo MCP por stdio: stdout está reservado para los mensajes JSON-RPC, y una sola línea de log ahí corrompe el stream para cualquier cliente MCP. Por eso `logger.ts` dirige Pino siempre a stderr (fd 2), en desarrollo y en producción. Cualquier proceso nuevo que hable un protocolo por stdio sigue el mismo criterio. Los tests con `InMemoryTransport` no detectan este problema; ver la verificación manual en `TESTING.md`.

## Guardrails del chat

Los guardrails (`ai/guardrail.ts` para la entrada, `guardrail-output.ts` para la salida, `guardrail-scope.ts` para la deriva, `guardrail-streak.ts` y `guardrail-plain-language.ts`) comparten el scope `chat.guardrail` (`guardrailLog`, en `guardrail-plain-language.ts`). Llevan un campo `event` para filtrar sin depender del texto. **Nunca se loguea el texto completo de la persona ni la respuesta íntegra del modelo**: solo previews cortos y metadata de decisión (`categories`, `score`, `context`, `reason`).

| `event` | Cuándo | Campos extra | Nivel |
|---|---|---|---|
| `chat.guardrail.input.block` | Un mensaje `user` (o un `system` del cliente, tratado como no confiable, `SECURITY.md` §23) superó el umbral de bloqueo (35). El turno se cortó antes de llamar al modelo con el rechazo determinista | `context` (`general`/`monitoring`), `categories`, `score` | `warn` |
| `chat.guardrail.input.flag` | Señal sospechosa por debajo del bloqueo (≥25) o proveniente de un tool result (las tools nunca bloquean). El turno continúa | `context`, `categories`, `score` | `warn` |
| `chat.guardrail.output.leak` | El middleware de salida detectó un marcador de fuga del system prompt en el stream. La respuesta se cortó con `GUARDRAIL_BLOCKED` | `context` (texto acumulado recortado a 100) | `warn` |
| `chat.guardrail.out_of_scope.miss` | Telemetría de deriva (`onEnd` de `streamText`): la respuesta no usó la línea canónica, no hubo `toolCalls` y no menciona `PRODUCT_VOCABULARY_TERMS`. Es una señal de calibración, no bloquea | `context`, `reason`, `userTextPreview` (recortado a 100) | `warn` |
| `chat.guardrail.output.provider_error` | El proveedor de IA falló al iniciar o durante el streaming | `err` | `error` |
| `chat.guardrail.output.plain_language_*` | La respuesta violó la regla de lenguaje simple (`_violation`), se corrigió (`_corrected`) o la corrección falló (`_correction_failed`, `_correction_error`) | `violations` o `err` | `warn`/`info`/`error` |
| `chat.guardrail.rejection_streak.break` | Una racha de rechazos seguidos alcanzó el umbral y el turno se cortó sin llamar al modelo | `context`, `streak` | `warn` |

Ejemplo:

```
{"level":40,"time":1750000000000,"scope":"chat.guardrail","event":"input.block","context":"general","categories":["override","..."],"score":41,"msg":"Chat bloqueado por guardrail de inyección antes de llamar al modelo"}
```

Las llamadas al modelo tienen además su telemetría propia (`ai/chat-telemetry.ts`).

## Descubrimiento y QA de navegador

El scope `browser.runner` lo comparten `browser/runner.ts` y sus módulos (`discovery.ts`, `event-config-preview.ts`, `paired-qa.ts`, `qa-finalize.ts`); `navigation-guard.ts` usa `browser.navigation-guard` (evento `navigation.blocked`) y `network-capture.ts` usa `browser.network`. Estos eventos permiten saber por qué el chat pasó a selección manual sin depender de la explicación que el modelo arma para la persona. **Nunca se loguean** `visibleText`, `description` ni `observedDataLayer` completos (pueden tener datos reales del sitio del cliente): solo cantidades, el `selector` elegido cuando hay `exactMatch` y el motivo corto de un fallo.

| `event` | Cuándo | Campos extra | Nivel |
|---|---|---|---|
| `browser.runner.find_element.result` | `findElement` (`discovery.ts`) terminó sin error, con o sin `exactMatch` | `sessionId`, `mode`, `candidateCount`, `hasExactMatch`/`exactMatchSelector` y `similarMatchCount` (modo single) o `patternMatchCount` (modo pattern) | `info` |
| `browser.runner.find_element.blocked` | `page.goto` o la búsqueda lanzó un error que indica un bloqueo externo real (CAPTCHA o detección de bots, `looksLikeExternalBlock`). Es el único camino por el que `blocked` sale marcado | `sessionId`, `reason` (mensaje técnico corto) | `warn` |
| `browser.runner.preview_event_config.result` | `runEventConfigPreview` (`browser_preview_event_config`) terminó, con o sin éxito | `sessionId`, `passed`, `error` (motivo corto si `passed: false`) | `info` |

## Pendiente

- Logging de requests HTTP de Fastify.
- Eventos estructurados propios para `runQaSuite` (`runner.ts`) y `runPairedQaSuite` (`paired-qa.ts`).
- Dónde se guardan los logs de la app instalada (se define con el instalador).
