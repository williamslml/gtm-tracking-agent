# AGENTS.md

Instrucciones para el agente de IA que desarrolla este repositorio. Es un plugin de Claude Code para Google Tag Manager y GA4: un servidor MCP local, skills y hooks.

## Reglas siempre activas

Lee completos estos tres archivos al empezar:

- [Seguridad](.claude/rules/security.md)
- [Economía de contexto](.claude/rules/context-economy.md)
- [Edición segura](.claude/rules/edicion-segura.md)

## Estructura

| Carpeta    | Contenido                                                                                |
| ---------- | ---------------------------------------------------------------------------------------- |
| `plugin/`  | Lo que se instala: manifiesto, hooks, skills y `plugin/server/` (generado, no se edita). |
| `server/`  | Servidor MCP en TypeScript y sus pruebas.                                                |
| `sdk/`     | SDK de tracking que corre en los sitios.                                                 |
| `scripts/` | Empaquetado, referencias generadas, evals y comprobaciones.                              |
| `docs/`    | Fuente de verdad del diseño.                                                             |

## Órdenes

```bash
npm run check
npm run typecheck
npm run lint
npm run test --workspace=server -- tests/<archivo>.test.ts
npm run sdk:build
npm run build
claude plugin validate ./plugin --strict
```

## Cómo trabajar

1. Una tarea por vez. Lo pendiente está en `ROADMAP.md`.
2. Lee la sección que corresponda de `docs/ARCHITECTURE.md`, `docs/API.md` y `docs/DATA.md`.
3. Si cambias una herramienta, primero cambia su firma en `docs/API.md` y usa la skill `add-mcp-tool`. No inventes nombres ni parámetros.
4. Si cambias `server/` o `sdk/tracking-sdk.js`, empaqueta (`npm run build`) y prueba (`npm run check`).
5. Al cerrar, quita la tarea de `ROADMAP.md` y deja lo decidido en `docs/`.

Los textos visibles siguen el glosario de `docs/CONVENTIONS.md`. Los comentarios de código explican solo un porqué que no se ve.

## Decisiones tomadas

No las reabras sin que se pida. El porqué está en `docs/ARCHITECTURE.md`. Si encuentras una razón técnica para cambiar una, dila; no la cambies en silencio.

- **Publicar y revertir, solo con la confirmación de la persona.** `gtm_publish_version` publica una versión que ya existe, o una anterior para volver atrás, después de un diálogo. Varias versiones pedidas juntas van en un solo diálogo; volver atrás, de una en una. No hay otro camino ni un parámetro que lo salte.
- **El pedido es el permiso para lo que se puede deshacer.** La skill pregunta solo si cambia el sitio real, no se puede deshacer, algo dejaría de medir, la prueba haría un envío, un registro o una compra, o falta un dato que no se puede deducir. Borrar tiene un solo diálogo por pedido, con la lista completa.
- **Sin base de datos.** Lo publicado se lee de GTM y las métricas de GA4. Propiedades, roles, Knowledge, catálogo, eventos vigilados e informes son notas `.md`: en esa carpeta no va otro formato, salvo las capturas en `img/` de cada requerimiento. Pendientes, QA y consentimientos van en `state.json`, en el equipo.
- **GTM y GA4 mediante Stape**, con una sola cuenta de Google. El límite es `server/src/stape/policy.ts`.
- **QA con el environment `latest`, en solo lectura.** Se crea una versión justo antes y `assertEntityPresentInVersion` comprueba que contenga el tag. `quick_preview` solo revisa que compile.
- **Workspace acumulado.** El aislado, solo si la persona lo pide.
- **Roles** constructor y distribuidor, con alcance por dominio, subdominio o rutas. Los confirma la persona.
- **Estilos** `sdk`, `native` o los dos, elegidos por evento. El SDK va solo en constructores confirmados que admiten `sdk`.
- **El SDK del plugin es opcional.** Cuando un evento lo necesita y no está decidido, y en el alta, se pregunta si la persona usa el suyo (en GTM o en el código del sitio), el del plugin o ninguno. Uno propio no se instala, migra ni modifica.
- **El SDK vive en este repositorio** y se puede usar sin el plugin: su guía está en `sdk/` y es la fuente de `event-config.md`.
- **Las versiones nuevas del SDK se avisan, no se aplican solas.** Avisan el plugin, la vista previa de GTM y un release de GitHub, desde `sdk/changelog.json`.
- **El SDK del plugin, solo por jsDelivr**, desde este repositorio de GitHub, con el commit exacto y SRI. Pasa por la misma revisión que cualquier cambio.
- **Plantillas oficiales de la galería**, con consentimiento guardado. Única excepción: `luratic/TikTok` para la base de TikTok, fijada por `sha`.
- **Nueve comandos:** `setup`, `client-context`, `audit`, `manage`, `fix`, `publish`, `rollback`, `events` y `health`. Probar no es un comando: lo hacen `manage`, `fix` y `publish` con lo pendiente, y `health` con lo publicado.
- **Nombres de eventos, en este orden:** lo que pide la persona, las convenciones del cliente (`conventions.md`), Knowledge y la convención por defecto del plugin, que vive en el código y no en las notas.
- **Lo propio de cada cliente se anota una vez.** Sus limitaciones van en `limitations.md` y sus decisiones en `decisions.md`, y se leen antes de trabajar.
- **Fuera de alcance:** sGTM, plantillas propias, equipos, cuentas, correos, alertas automáticas y servicios propios en internet.

## Límites

- No escribas en un contenedor real ni uses sitios en producción para probar.
- No subas una versión nueva del SDK a GitHub sin que se pida, ni cambies un archivo de `sdk/releases/` ya publicado.
- No muestres ni registres secretos. No pongas datos de clientes en el repositorio.
- No borres servidores, releases ni archivos desde los que algún sitio cargue el SDK, ni la etiqueta `historial-original`: conserva el commit desde el que lo cargan los sitios.
- Cada trabajo va en su rama, con un commit por cambio, sin firmas de herramientas ni números de versión. No se integra en `main` sin que la persona lo confirme.

## Cuándo preguntar

- Una herramienta o un parámetro que no está en `docs/API.md`.
- Una dependencia nueva, si las actuales no resuelven el caso.
- Dos documentos que se contradicen, o un documento y el código.
- Cualquier cambio que afloje una regla de `.claude/rules/security.md`.
