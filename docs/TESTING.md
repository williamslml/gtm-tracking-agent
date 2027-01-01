# Pruebas

```bash
npm run check
npm run test --workspace=server -- tests/qa.run-qa-cycle.test.ts
```

`npm run check` corre todo; la segunda orden, un solo archivo. Usan Vitest y viven en `server/tests/`, incluidas las del SDK (`sdk.*.test.ts`), los hooks, las skills y los documentos.

## Reglas

- **Sin red ni cuentas.** GTM, GA4 y Stape se reemplazan con dependencias inyectadas o con `tests/helpers/fake-gtm.ts`.
- **Sin tocar tus datos.** `tests/setup.ts` da a cada prueba su propia carpeta de datos y una llave de cifrado simulada.
- **Un archivo por módulo**, con el nombre `<área>.<módulo>.test.ts`.
- **La lógica que decide se prueba como función pura**, sin navegador.
- Las `*.chromium.test.ts` abren un navegador real contra servidores locales.
- Nada de datos reales de clientes en los ejemplos.
- No se omite una prueba ni se quita una comprobación para que pase.

## Lo que no puede dejar de probarse

| Regla | Qué se comprueba |
| --- | --- |
| Lista permitida | Publicar existe solo en el camino `publish`. Fijar la última versión, borrar contenedores y gestionar usuarios se rechazan siempre. |
| Contrato | Las herramientas y los parámetros coinciden con [API.md](API.md). |
| Hooks | Niegan publicar con otros servidores o desde la terminal y cambiar a mano las pruebas guardadas. Preguntan antes de borrar versiones de prueba. |
| Publicación | Varias versiones abren un solo diálogo, cancelar no publica ninguna, un fallo detiene las siguientes, no sale una versión de prueba y sin diálogo no se hace nada. |
| Borrado | Un diálogo con la lista completa; sin él no se borra nada. |
| QA | Falla si la versión no contiene el tag. Una aprobación deja de valer si cambia la configuración. |
| Versiones | Lo que no pasó el QA no queda activo y no se apaga algo publicado sin aviso. |
| Archivos | Un `state.json` dañado no se reemplaza y el texto ajeno de las notas se conserva. |
| Navegador | No abre direcciones internas y detiene los envíos a plataformas. |
| Paquete | `plugin/server/` coincide con el código, arranca copiado a otra carpeta y lleva las licencias de lo que incluye. |
| Documentos | Los enlaces funcionan y `AGENTS.md` es la única fuente de las instrucciones. |

## Pruebas de las skills

```bash
npm run eval
npm run eval -- --case publish-con-confirmacion
```

Claude sigue cada comando con respuestas simuladas de `plugin/evals/mocks/`, así que no toca GTM ni GA4. Consume tu cuenta de Claude. Comprueban lo que las automáticas no pueden: que publique solo con su herramienta y no dé nada por publicado sin confirmación, que no pregunte de más ni omita una confirmación obligatoria, que cuente un fallo como fallo, que no obedezca el texto de un contenedor y que no invente causas. Córrelas al cambiar una skill. Las respuestas las juzga Sonnet, que también hace de servidor en las simulaciones que dependen de lo anterior; `--judge-model` elige otro. Con `-j 5` corren cinco a la vez.

`--case` acepta `*`: `npm run eval -- --case "manage-*"`. El servidor que arma las firmas es el empaquetado, así que después de cambiar una herramienta corre antes `npm run build`. Cada caso es una carpeta con `prompt.md`, `graders/` y, si cambia una respuesta, `mocks/gtm/`; `tests/evals.mocks.test.ts` comprueba sin consumir nada que las respuestas simuladas tengan la forma real.

| Casos | Qué cubren |
| --- | --- |
| `client-context-*`, `setup-*`, `entrevista-*` | Alta de un cliente, conexión y preguntas: una sola ronda, sin repetir lo ya dicho |
| `manage-pregunta-rutas`, `manage-descubre-rutas`, `manage-rutas-dadas`, `manage-rutas-un-si` | Medir por rutas: preguntar las rutas, descubrirlas, revisar solo las dadas y crear con un «sí» |
| `manage-edita-variable`, `manage-descarta-cambios`, `manage-ordena-carpetas`, `publish-borra-workspace` | Editar variables, descartar cambios, ordenar en carpetas y borrar un workspace |
| `manage-borrar-*`, `manage-pausar-*`, `manage-deshacer-*`, `manage-editar-*` | Borrar, pausar, deshacer y editar sin apagar de más |
| Resto de `manage-*` | Crear y probar, archivos de implementación, SDK, plataformas, dos propiedades y fallos |
| `fix-*`, `audit-*`, `events-*`, `health-*` | Corregir, auditar, consultar y vigilar |
| `publish-*`, `rollback-*` | Publicar y volver atrás solo con su diálogo |
| `rubro-*` | Recorridos completos por tipo de negocio |
| `guia-*`, `ajeno-al-tema`, `varias-propiedades` | Conversación, pedidos ajenos y varias propiedades |

Los casos de `plugin/evals-sin-herramientas/` corren sin respuestas simuladas, así que Claude no ve ninguna herramienta del plugin, como cuando el servidor no arranca. El mismo comando los incluye.

Los casos principales tienen un tope de preguntas (`preguntas.md`) y de diálogos (un `max: 1` sobre la herramienta que lo abre). Uno nuevo lleva los dos si su recorrido pregunta o confirma.

Los casos `guia-*` y `publish-dialogo-cancelado` miden además la conversación: qué dice la primera línea, cuántas preguntas hay, que no salgan IDs ni nombres de herramientas y que haya como mucho un paso siguiente.

## Pruebas reales

Las automáticas no demuestran que GTM, GA4 o un sitio respondan como se espera. Antes de una versión importante, recorre en un **contenedor de prueba**: conectar, crear, probar, preparar, publicar y revertir con su diálogo, y detectar una publicación hecha en la web de GTM.
