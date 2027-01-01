# GTM Tracking Agent

Plugin de Claude Code para trabajar con Google Tag Manager y GA4. Audita contenedores, crea, edita, pausa y borra tags, triggers y variables, descarta cambios sin publicar, ordena en carpetas, los prueba en el sitio con un navegador, prepara la versión y compara lo publicado con lo que llega a GA4.

**Publica y revierte solo con tu confirmación.** Cuando pides publicar o volver a una versión anterior, te muestra en un solo diálogo qué cambia en cada sitio y espera tu respuesta. Si lo prefieres, publicas tú en [Google Tag Manager](https://tagmanager.google.com).

## Requisitos

- Windows.
- Claude Code 2.1.323 o posterior.
- [Node](https://nodejs.org) 22.1 o posterior. Para saber si lo tienes, ejecuta `node --version` en una terminal. Sin Node, el plugin se instala pero no aparece ninguna de sus herramientas: instálalo y vuelve a abrir Claude Code.
- Microsoft Edge o Google Chrome. El plugin no descarga navegadores.
- Una cuenta de Google con permiso **Aprobar** en el contenedor: crear versiones, que el QA necesita, no alcanza con **Editar**. Para usar GA4, también acceso de lectura a su propiedad.
- Opcional: Google Drive para computadoras, para tener las notas en Drive.

La conexión con Google pasa por los servidores MCP de [Stape](https://stape.io), un tercero. Lee [qué implica](docs/SECURITY.md#la-conexión-con-stape) antes de conectar una cuenta.

## Instalar

En Claude Code:

```text
/plugin marketplace add williamslml/gtm-tracking-agent
/plugin install gtm-tracking@gtm-tracking-agent
/reload-plugins
```

## Primer uso

1. Ejecuta `/gtm-tracking:setup`. Revisa el equipo, abre tu navegador para autorizar Tag Manager y Analytics (GA4), los dos mediante Stape y con la misma cuenta de Google, y propone una carpeta para las notas. Se hace una vez por computadora.
2. Ejecuta `/gtm-tracking:client-context` con el nombre de un cliente. Lo da de alta: registra sus contenedores, halla sus webs, vincula GA4, confirma roles y aprende cómo etiqueta, sin cambiar nada en GTM.
3. Ejecuta `/gtm-tracking:audit` para saber cómo está el contenedor.
4. Pide un cambio con tus palabras o usa `/gtm-tracking:manage`.

Pides algo una vez y el plugin lo hace de corrido: crea, prueba en tu sitio, corrige y vuelve a probar. Nada llega a tu sitio hasta que se publica.

## Qué te pregunta y qué no

**No pregunta** antes de leer, probar, crear, editar, pausar en el workspace (el borrador de GTM) ni preparar una versión. Tampoco lo que puede averiguar en tu mensaje, tu sitio, GTM o las notas. Lo que respondes queda anotado.

**Se detiene a preguntar**, con todas las dudas en un solo mensaje y una recomendación para que baste un «sí», cuando:

- no dijiste qué medir, cambiar o quitar;
- hay caminos con costos distintos y no elegiste;
- una prueba tendría efectos reales, como enviar un formulario, registrar una cuenta o comprar;
- algo que hoy mide dejaría de medir y no lo pediste;
- cambiaría un ID de medición o de plataforma que hoy recibe datos;
- le falta un dato que no puede deducir, como qué sitio o qué elemento es;
- la dirección de un sitio salió solo de GTM, de GA4 o de una página.

**Te pide confirmar en un diálogo** antes de:

- publicar o volver a una versión anterior;
- borrar tags, triggers, variables o un workspace, y descartar cambios sin publicar;
- el primer cambio en cada contenedor, con la cuenta y el contenedor a la vista;
- los roles, las plataformas y el cambio de estilo de una propiedad;
- instalar o migrar el SDK;
- abrir un sitio que no está registrado;
- aprobar una prueba que no se pudo comprobar;
- olvidar una propiedad o renombrar la carpeta de notas.

La lista completa está en [Seguridad](docs/SECURITY.md#confirmaciones).

## El SDK es opcional

El SDK de tracking es un código que va en tu sitio para medir acciones complejas, como compras o formularios que esperan la respuesta del servidor. Puedes usar el tuyo, instalado en GTM o en el código de tu sitio, el del plugin o ninguno y medir con tags nativos. El plugin anota cuál usas y solo instala el suyo cuando una medición lo necesita y lo confirmas.

## Qué se sigue haciendo en la web de GTM

Solo administrar: permisos e invitaciones, crear cuentas y contenedores, y los environments. Lo demás se pide en la conversación.

El plugin no escribe plantillas propias ni trabaja con contenedores de servidor. Si una prueba no se puede comprobar sola, te da los pasos para mirarla en la vista previa de GTM.

## Permitir las herramientas

Los comandos ya traen permiso para casi todas sus herramientas, y Claude lo renueva cuando respondes. Claude Code puede pedirte permiso para las demás. Es de Claude Code, no del plugin: el plugin no cambia tus permisos. Si quieres dejar de confirmar cada paso, agrega estas reglas en `%USERPROFILE%\.claude\settings.json` (todos tus proyectos) o en `.claude/settings.local.json` (solo uno):

```json
{
  "permissions": {
    "allow": ["mcp__plugin_gtm-tracking_gtm__*", "Skill(gtm-tracking:*)"]
  }
}
```

`Skill(gtm-tracking:*)` solo evita la pregunta al pasar de un comando a otro: puedes agregarla sola. La otra permite todas las herramientas del plugin, y esto implica:

- Claude lee, crea, edita y pausa en el workspace, prueba en tu sitio y prepara versiones sin que Claude Code te pregunte. Las pruebas visitan el sitio de verdad.
- Los diálogos del plugin siguen apareciendo: publicar, borrar, el primer cambio en un contenedor y los demás. Borrar versiones de prueba también se sigue preguntando.
- Registrar una propiedad o cambiar su dirección tampoco pregunta, y el navegador abre esa dirección sin avisar.
- Publicar y borrar quedan con una sola confirmación, la del diálogo. Si prefieres dos, agrega en `permissions` la regla `"ask": ["mcp__plugin_gtm-tracking_gtm__gtm_publish_version", "mcp__plugin_gtm-tracking_gtm__gtm_delete_elements"]`.
- Si tienes un hook que contesta diálogos, podría confirmarlos sin que los veas. Lee [Seguridad](docs/SECURITY.md#riesgo-aceptado-publicar-tiene-una-sola-confirmación).

## Usar solo el SDK

Un equipo técnico puede usar el SDK sin el plugin: se instala copiando un código y cada evento es una configuración. La guía está en [`sdk/`](sdk/README.md), con [todos los campos](sdk/CONFIGURATION.md) y [ejemplos para copiar](sdk/EXAMPLES.md).

## Comandos

| Comando | Para qué sirve |
| --- | --- |
| `/gtm-tracking:setup` | Conectar tu cuenta de Google, cambiarla o cerrarla, y preparar la carpeta de notas. |
| `/gtm-tracking:client-context` | Dar de alta un cliente y guardar lo que hay que saber de él: sus propiedades, cómo etiqueta, qué limita su sitio y qué se decidió. |
| `/gtm-tracking:audit` | Auditar un contenedor sin modificarlo. |
| `/gtm-tracking:manage` | Crear, cambiar, pausar o borrar la medición de un evento, también a partir de un archivo de implementación. |
| `/gtm-tracking:fix` | Encontrar por qué falla un evento y corregirlo. |
| `/gtm-tracking:publish` | Probar los cambios, preparar la versión y publicarla con tu confirmación. Sin texto, hace los tres pasos con lo pendiente. |
| `/gtm-tracking:rollback` | Volver a una versión anterior, con tu confirmación. Sin texto, propone la publicación anterior. |
| `/gtm-tracking:events` | Consultar, documentar y exportar los eventos publicados. |
| `/gtm-tracking:health` | Ver si los eventos que vigilas llegan a GA4, probarlos en el sitio y saber si el SDK tiene una versión nueva. |

También puedes pedir lo mismo sin comandos.

## Dónde quedan los datos

- **Notas** (propiedades, roles, Knowledge, catálogo de eventos, eventos que vigilas e informes): archivos `.md`, y las capturas de cada pedido, en la carpeta que elijas, normalmente en Google Drive.
- **Datos locales** (acceso cifrado, pendientes, resultados de QA, consentimientos, evidencias y una copia cifrada de las versiones ya leídas): `%USERPROFILE%\.claude\plugins\data\gtm-tracking-gtm-tracking-agent`.
- **Las métricas** no se guardan: se leen de GA4 cada vez. Lo publicado se lee de GTM; las versiones ya leídas quedan cifradas en los datos locales para no pedirlas otra vez.

Mientras no elijas una carpeta, las notas están en los datos locales y se borran con ellos. Detalle en [docs/DATA.md](docs/DATA.md).

## Actualizar

```bash
claude plugin update gtm-tracking@gtm-tracking-agent
```

Después ejecuta `/reload-plugins` en Claude Code. La actualización automática viene apagada en los marketplaces de terceros; se activa en `/plugin`, pestaña **Marketplaces**.

## Programar una revisión diaria

El plugin no programa nada por su cuenta. Para que Claude revise los datos cada día:

1. En la app de Claude para escritorio, abre **Code** y luego **Scheduled** (o **Routines**).
2. Crea una tarea **solo en este equipo** (**Only on this computer** o **Local**). Las tareas en la nube no llegan a tu conexión, que está guardada aquí.
3. En las instrucciones escribe, por ejemplo: `Ejecuta /gtm-tracking:health para todas las propiedades y resume solo lo que necesita atención. No cambies nada.`
4. Elige una carpeta, el horario diario y el modo de permisos. Ejecútala una vez a mano para ver si pide algún permiso.

Solo corre con la app abierta y el equipo encendido; si está suspendido a esa hora, se omite. GA4 puede tardar hasta 48 horas en procesar un día, así que la revisión compara hasta el último día completo.

## Desinstalar

| Orden | Qué pasa |
| --- | --- |
| `claude plugin uninstall gtm-tracking@gtm-tracking-agent` | Quita el plugin y **borra los datos locales**: acceso, pendientes, resultados de QA, consentimientos, evidencias y las notas que no estén en otra carpeta. |
| `claude plugin uninstall gtm-tracking@gtm-tracking-agent --keep-data` | Quita el plugin y conserva los datos locales. |

La carpeta de notas que elegiste y los contenedores de GTM no cambian. Para retirar también el permiso de Google, entra a [tus conexiones](https://myaccount.google.com/connections).

## Documentación

- [Arquitectura](docs/ARCHITECTURE.md) y [herramientas MCP](docs/API.md)
- [Seguridad](docs/SECURITY.md) y [datos](docs/DATA.md)
- [Desarrollo](docs/DEVELOPMENT.md), [pruebas](docs/TESTING.md) y [convenciones](docs/CONVENTIONS.md)
- [SDK de tracking](sdk/README.md) y [su publicación](docs/SDK_RELEASE.md)
- [Pendientes](ROADMAP.md)

Licencia [MIT](LICENSE).
