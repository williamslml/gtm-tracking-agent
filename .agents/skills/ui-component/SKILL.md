---
name: ui-component
description: Se activa al construir pantallas del producto (chat, pendientes, aprobación, catálogo, historial) en apps/frontend/. Fuerza shadcn/ui + Tailwind con tokens de tema oklch (uno cálido y claro, uno frío y oscuro; inspiración de diseño en TECH_STACK.md), sin hex sueltos ni nombres de marca en nada visible en el HTML, y todo el copy en español latinoamericano neutro sin voseo ni patrón "Texto A - Texto B".
---

# ui-component

Guía para construir componentes y pantallas de `apps/frontend/` (Next.js: chat, panel de pendientes, panel de aprobación, catálogo de eventos, historial de publicaciones).

## Cuándo se activa

- Trabajo dentro de `apps/frontend/`.
- El usuario pide "componente", "pantalla", "panel", "toggle de tema", o nombra una de las pantallas de `REQUIREMENTS.md`.

## Stack (decidido, no reabrir)

shadcn/ui + Tailwind CSS (`TECH_STACK.md`), TanStack Table para el catálogo de eventos, TanStack Query para data fetching, React Hook Form para formularios.

**Excepción única: gráficas de la pantalla "Monitoreo".** Esa pantalla (`components/monitoring-panel.tsx`) usa el **AreaChart v1.0.0 de Tremor Raw** (copia literal de GitHub, sin `tremor-id`, en `components/charts/area-chart.tsx` más helpers `lib/get-y-axis-domain.ts`, `lib/has-only-one-value-for-key.ts`, `hooks/use-on-window-resize.ts` y `lib/chart-colors.ts` mapeado a tokens) sobre `recharts` v3, más `Delta` propio. Reglas para esos archivos, SOLO esos:
- Color de serie/severidad siempre vía `lib/chart-colors.ts` (clases `stroke-*`/`fill-*` de los tokens del tema), nunca hex/rgb ni la paleta default de Tailwind (`blue-500`, etc.). El cursor del tooltip usa `var(--border)`, no `#d1d5db`.
- Ningún ícono de `@remixicon/react` (lo pedía el fragmento original de Tremor): usar `lucide-react`, ya instalada.
- Ninguna otra pantalla del producto importa de `components/charts/`. Un uso fuera de Monitoreo reabre esta excepción sin pedirlo.

## Theming, regla dura: todo color vía variable CSS del tema

Nunca un `#hex` ni `rgb()` suelto dentro de un componente. Todo color se consume vía las clases utilitarias de Tailwind mapeadas a las variables del tema (`bg-background`, `text-foreground`, `bg-primary`, `text-primary-foreground`, `border-border`, `bg-muted`, `text-muted-foreground`, `bg-accent`, `ring-ring`, y los tokens de estado `bg-destructive`/`text-destructive-foreground`, `bg-success`/`text-success-foreground`, `bg-warning`/`text-warning-foreground` para pendiente/aprobado/error), definidas una sola vez en `globals.css` (o el archivo de tema de shadcn) en formato `oklch`. El porqué de la paleta (de dónde sale la inspiración visual de cada modo) está en `TECH_STACK.md`, sección 3.4. Aquí van solo los valores a implementar; los nombres de los tokens nunca llevan marca (ver `CONVENTIONS.md`).

### Tokens del tema (referencia, no modificar sin discutirlo)

**La fuente de verdad es `apps/frontend/app/globals.css`** (+ `tailwind.config.cjs`); este bloque es un espejo para cuando se trabaja sin abrir ese archivo. Si divergen, gana `globals.css`.

```css
:root {
  /* Modo claro: cálido. Ver TECH_STACK.md para la inspiración de diseño */
  --background: oklch(0.98 0.010 75);
  --foreground: oklch(0.27 0.012 55);
  --card: oklch(0.99 0.008 75);
  --card-foreground: oklch(0.27 0.012 55);
  --border: oklch(0.90 0.012 65);
  --divider: oklch(0.85 0.012 65);        /* línea de header/footer de los diálogos */
  --muted: oklch(0.94 0.010 70);
  --muted-foreground: oklch(0.52 0.012 55);
  --primary: oklch(0.48 0.020 255);
  --primary-foreground: oklch(0.98 0.010 75);
  --ring: oklch(0.48 0.020 255);
  /* Estado (pendiente/aprobado/error) */
  --destructive: oklch(0.58 0.190 25);
  --destructive-foreground: oklch(0.98 0.010 75);
  --success: oklch(0.60 0.130 150);
  --success-foreground: oklch(0.98 0.010 75);
  --warning: oklch(0.75 0.150 85);
  --warning-foreground: oklch(0.30 0.050 85);
}

.dark {
  /* Modo oscuro: frío. Ver TECH_STACK.md para la inspiración de diseño */
  --background: oklch(0.17 0.010 265);
  --foreground: oklch(0.96 0.004 265);
  --card: oklch(0.20 0.010 265);
  --card-foreground: oklch(0.96 0.004 265);
  --border: oklch(0.28 0.010 265);
  --divider: oklch(0.34 0.012 265);
  --muted: oklch(0.23 0.010 265);
  --muted-foreground: oklch(0.68 0.010 265);
  --primary: oklch(0.66 0.090 285);
  --primary-foreground: oklch(0.98 0.005 265);
  --ring: oklch(0.66 0.090 285);
  --destructive: oklch(0.62 0.180 25);
  --destructive-foreground: oklch(0.98 0.005 265);
  --success: oklch(0.65 0.130 150);
  --success-foreground: oklch(0.98 0.005 265);
  --warning: oklch(0.75 0.140 85);
  --warning-foreground: oklch(0.20 0.030 85);
}
```

No hay `--accent`/`--accent-foreground` porque ningún componente los necesita. Los tokens de estado también tienen su versión "subtle" (`--success-subtle`, `--warning-subtle`, `--destructive-subtle`, `--info-subtle` y sus `-foreground`) para badges y avisos, y el visor de código usa los suyos (`--code-tag`, `--code-keyword`, `--code-string`, `--code-number`, `--code-comment`), todos en `globals.css`.

Si el setup de shadcn/ui en uso todavía no soporta `oklch` en el momento de scaffoldear, convertir estos mismos valores 1:1 a HSL. Nunca recalcular la paleta desde cero.

## Toggle de modo

Accesible desde la interfaz (sidebar o header), persistido (ej. `next-themes` o localStorage), nunca solo `prefers-color-scheme` sin opción manual.

## Convenciones de componente

Dirección visual: moderna, con aspecto de app y no minimalista (SaaS elevado con profundidad, referencia Linear y Vercel Dashboard). La jerarquía se marca con profundidad (`shadow-sm`/`shadow-md`/`shadow-lg`, nunca sombras duras tipo `shadow-2xl` con offset marcado) y con acento de color de `primary`, siempre compuestos a partir de los tokens del tema (`bg-primary/10`, `bg-gradient-to-b from-primary to-primary/90`, etc.), nunca con hex/rgb sueltos.

- **Burbujas de chat**: igual que el resto de la app, con profundidad real. La burbuja del emisor (usuario) lleva `bg-gradient-to-b from-primary to-primary/90` + `shadow-sm` (mismo tratamiento que el botón primario); la del receptor (asistente) lleva `border border-border` + `bg-muted` + `shadow-sm` (mismo tratamiento de superficie que una card, sobre `bg-muted` en vez de `bg-card` para diferenciarse de las cards reales). También se diferencian por alineación.
- **Sidebar**: el ítem activo lleva un indicador de color (`border-l-2 border-primary` + `bg-primary/10` + texto `text-primary`), no solo cambio de fondo neutro.
- **Botones primarios/destructivos**: gradiente sutil (`bg-gradient-to-b from-<color> to-<color>/90`) + `shadow-sm` en reposo y `shadow-md` en hover, para dar sensación de elevación en la acción principal. Los secundarios (`outline`/`ghost`) son planos para no competir visualmente.
- **Cards/diálogos/drawer**: `shadow-sm` (cards) o `shadow-lg` (diálogos/drawer, flotan sobre overlay) + esquinas `rounded-xl`/`rounded-lg` en vez de `rounded-md`.
- **Tablas y paneles** (catálogo, historial, aprobación): la jerarquía es por espaciado y tipografía. El color queda reservado para estado (pendiente/aprobado/error) y para `primary` en acciones/navegación, no se tiñe el fondo de secciones enteras.

### Clases canónicas

Antes de inventar una variante, usa estas, que son las que usa toda la app:

- **Título de diálogo/alert/sheet**: `text-base font-medium`, definido **una sola vez** en `components/ui/dialog.tsx`, `alert-dialog.tsx` y `sheet.tsx`. No le pongas `className` con tamaño/peso propio.
- **Encabezado de header/footer de diálogo**: `-mx-6 mb-0 border-b border-divider px-6 pb-4` (header) y `-mx-6 -mb-6 flex items-center justify-between border-t border-divider px-6 py-4` (footer). El `-mx-6 … px-6` hace que la línea divisoria llegue de borde a borde; el token del separador es `--divider`, no `--border`.
- **Tabla**: contenedor `overflow-hidden rounded-lg border border-border`; `th` = `px-4 py-2.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground` (la última columna, sin título, con `<span className="sr-only">Acciones</span>`); `td` = `px-4 py-3`; filas `border-b border-border last:border-b-0`; celdas con datos largos, `break-words` (alias) o `break-all` (IDs) para que la tabla nunca desborde.
- **Label chico en mayúsculas** (el "micro-label"): `text-xs font-semibold uppercase tracking-wide text-muted-foreground`. Si el contexto exige más chico, baja el tamaño pero **mantén** el `font-semibold` y el `tracking-wide` (nunca `font-bold`, nunca `tracking-wider`).
- **Pill de estado**: `inline-flex h-8 min-w-32 items-center justify-center gap-1.5 rounded-full border border-border px-3 text-xs font-semibold text-foreground`, con el color solo en el punto (`h-1.5 w-1.5 rounded-full bg-success`/`bg-destructive`) y hover subrayado en la etiqueta.
- **Iconos**: `h-4 w-4` en títulos de diálogo y inputs, `h-3.5 w-3.5` en botones chicos/acciones de fila, `h-3 w-3` dentro de badges.

## Idioma y copy: regla dura para TODO texto visible para el usuario

Todo el contenido humano-legible del proyecto (títulos, subtítulos, botones, labels, placeholders, tooltips, modales, toasts, alertas, mensajes de éxito/error/advertencia/información, empty states, loading states, mensajes de validación, tablas, menús, navegación, help text, onboarding, y también la documentación/skills/prompts que generan ese texto) se escribe en **español latinoamericano neutro**. Nunca aplica a comentarios de código, que siguen en el estilo que ya tengan.

**No es solo una regla de `apps/frontend/`.** El mensaje de un `AppError` en `apps/backend/src` (`throw new AppError('VALIDATION_ERROR', '...')`) termina en un toast o en el texto de un diálogo tal cual, así que cae bajo esta misma regla completa. Mismo criterio para `reason` en `qa/failure-classifier.ts` y cualquier string que un endpoint devuelva para mostrarse directo al usuario. Antes de cerrar cualquier cambio en el backend que agregue o edite un mensaje de error o un texto de razón/motivo, pásalo por este mismo checklist.

### Ni muy corto ni muy técnico: narrativo

El mensaje tiene que leerse como una oración real dicha por una persona, no como un volcado de la causa técnica interna. Nombrar la causa en términos que un usuario del producto entienda (`"la página puede estar bloqueando la automatización"`, no `"CAPTCHA, detección de bot, o timeout de navegación"`), y decir qué hacer o qué sigue, sin enumerar todas las variantes técnicas posibles entre paréntesis. Ni una sola palabra suelta a modo de status (`"Bloqueado."`) ni un párrafo con la causa raíz completa: el largo correcto es 1-2 oraciones que expliquen qué pasó y qué hacer al respecto.

### Sin voseo, nunca

Prohibido "podés/tenés/querés/hacé/ingresá/revisá/elegí/conectá/volvé/probá/intentá" y cualquier conjugación de vos. Usar siempre tú: "puedes/tienes/quieres/haz/ingresa/revisa/elige/conecta/vuelve/prueba/intenta". Tampoco usar otros regionalismos marcados (che, boludo, laburo, etc.) ni expresiones asociadas a un país específico.

### Prohibido unir dos ideas con guion o raya, en cualquier forma

Esto no es solo el patrón "Texto A - Texto B" (concepto + explicación, resultado + detalle, título + descripción): también está prohibido usar la raya (—) o el guion como conector DENTRO de una misma oración para pegar una idea a otra, algo como `"El evento no llegó — puede ser un bloqueo del sitio, revisalo antes de aprobar"`. Aplica también a los mensajes de error del backend (`AppError`, `reason` de `failure-classifier.ts`), no solo a labels de UI. Reescribir siempre como oraciones separadas, unidas con un punto o con un conector real ("porque", "así que", "por eso"): `"El evento no llegó. Puede ser un bloqueo del sitio, así que conviene revisarlo antes de aprobar."` Si título y descripción son ambos necesarios como elementos visuales, usar dos elementos separados (`CardTitle`/`CardDescription`, `AlertDialogTitle`/`AlertDialogDescription`), nunca un solo string con guion. Una raya usada como placeholder de "sin dato" en una celda de tabla (`<span>—</span>`) no es este patrón: es un símbolo, no texto unido, y se deja igual. Antes de dar por cerrado cualquier texto nuevo, releerlo en voz alta: si tiene una raya o un guion uniendo dos cláusulas, no está listo.

### Brevedad y sin redundancia

Mensajes cortos, directos, sin relleno. Evitar "éxito/exitoso/exitosamente/correctamente" cuando no agregan información (`"Los cambios se guardaron"`, no `"Guardado exitoso - Los cambios se guardaron correctamente"`). Nunca traducir literal del inglés si suena forzado en español; escribir como lo diría el equipo de producto, no como una traducción.

### Toasts: 1 acción → 1 toast → 1 mensaje breve

Nunca partir el resultado de una sola acción en varios toasts consecutivos.

### Ningún mensaje sin salida

Un error/info que implica una acción del usuario ("inicia sesión", "pide uno nuevo", "revisa la conexión") va siempre acompañado de un control real (botón, link, navegación automática) en la misma vista que la ejecute, nunca solo texto informativo sin forma de actuar.

### Terminología consistente

Un mismo concepto usa siempre la misma palabra en todo el proyecto (si es "cuenta", no alternar con "perfil"/"usuario"/"credencial" para lo mismo; igual con "propiedad"/"contenedor"/"permiso"/"conexión"/"configuración"/"integración").

## Nombres sin marca: regla dura, ver CONVENTIONS.md

Todo lo que termina visible en el HTML renderizado (`className`, `id`, `data-*`, `aria-label`, variables CSS) se nombra por su **rol en la interfaz**, nunca por marca/proveedor/proyecto, porque cualquiera lo inspecciona con clic derecho sin acceso al repo. Ejemplos: `id="sidebar"`, no `id="claude-style-sidebar"`; `--color-accent`, no `--claude-accent`; `data-tag-id` sí vale (describe una entidad real de GTM), pero `GtmSidebar`/`.gtm-button`/`id="gtm-header"` no (un componente visual genérico no lleva "gtm" solo porque el producto trabaja con GTM, ver `CONVENTIONS.md`). Si el componente muestra el nombre del producto (header, título de página, email), es la única excepción y se lee de la constante `APP_NAME` (nunca hardcodeado en JSX).

## Diálogos y modales: sin controles de cerrar redundantes

`DialogContent` (`ui/dialog.tsx`) siempre renderiza una X de cerrar en la esquina. `AlertDialogContent` (`ui/alert-dialog.tsx`) NO tiene X, así que ahí sí corresponde `AlertDialogCancel` en el footer. Un `Dialog` normal no lleva un botón "Cancelar" en el footer cuyo único efecto sea cerrar (`setOpen(false)`) o descartar un borrador local, porque eso ya lo hace la X. Antes de agregar un botón "Cancelar"/"Cerrar" al footer de un `Dialog` (no `AlertDialog`), pregúntate: ¿hace algo DISTINTO de cerrar el diálogo (por ejemplo, cancela un sub-form anidado, no el diálogo entero)? Si no, sácalo y deja solo la X más el botón de la acción primaria (`Aplicar`/`Confirmar`/`Conectar`).

## Checklist de cierre

- [ ] Probado visualmente en modo claro y modo oscuro (el toggle funciona en el componente nuevo).
- [ ] Sin hex/rgb hardcodeado: grep rápido de `#[0-9a-fA-F]{3,8}` y `rgb(` sobre los archivos tocados antes de cerrar.
- [ ] Sin nombres de marca/proveedor en `className`/`id`/`data-*`/`aria-label`/variables CSS: grep de Claude/Codex/Anthropic/Gemini/OpenAI/Resend/Inngest/Fastify/Drizzle/Next/Auth/GTM Tracking Agent/gtm-agent, y de "gtm" fuera de una entidad real de GTM. Excepción aceptada: las clases `lucide`/`lucide-*` que inyecta `lucide-react` en cada ícono no son un hallazgo, ver `CONVENTIONS.md`.
- [ ] Texto de marca (si aplica) vía `APP_NAME`, no hardcodeado.
- [ ] La elevación/color de acento usada compone tokens del tema (`shadow-*` + `bg-primary/…`, `bg-gradient-to-b from-<token> to-<token>/…`), nunca hex/rgb sueltos ni sombras duras con offset marcado.
- [ ] Todo texto nuevo (frontend Y backend: cualquier `AppError`/`reason` nuevo cuenta) en español latinoamericano neutro, sin voseo, sin guion/raya uniendo dos ideas en ningún punto del string, sin redundancia ("exitoso"/"correctamente" innecesarios), sin jerga técnica cuando hay una forma cotidiana de decir lo mismo, y de 1-2 oraciones (ni una palabra suelta, ni un párrafo). Si el mensaje implica una acción, hay un control real que la ejecuta en la misma vista.
- [ ] Si el componente usa `Dialog`/`DialogContent` (no `AlertDialog`), ningún botón "Cancelar"/"Cerrar" del footer duplica lo que ya hace la X integrada.
- [ ] Usaste las clases canónicas de la sección de arriba y **no** agregaste un override de tamaño/peso al título del diálogo, ni una variante nueva de `th`/`td`, ni un `tracking-wider`/`font-bold` en un micro-label (grep rápido de `tracking-wider` y de `DialogTitle className` sobre los archivos tocados).
