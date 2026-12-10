'use client';

import { useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ArrowLeft, Check, Copy, Download } from 'lucide-react';
import { Button } from './ui/button';
import { api } from '../lib/api-client';
import { DialogHeader, DialogTitle } from './ui/dialog';
import { Tabs, TabsContent, TabsList, TabsTrigger } from './ui/tabs';

/**
 * Popup de instalación del SDK de tracking (pedido explícito del usuario,
 * 2026-09-17): se abre al hacer clic en "Instalado" del detalle de la propiedad
 * y muestra las dos formas de instalarlo.
 *
 * Navegación "ir y volver" (nada de popup sobre popup): el detalle de la
 * propiedad se cierra al abrir esto y "Volver" regresa al detalle. Los snippets
 * salen del backend (`GET .../sdk-install-options`, la misma fuente que genera
 * el tag), así que nunca quedan desincronizados.
 *
 * El **cuerpo** replica el mockup `dialog-instalacion.htm` (pedido explícito):
 * una instrucción que cambia según la pestaña y una ventana estilo consola/IDE
 * con su barra de pestañas (punto de estado + ícono), numeración de líneas y
 * resaltado del código — con los colores y la tipografía del producto, nunca
 * los grises/hex del mockup. El header y el footer no siguen el mockup: se
 * quedan como están.
 */
interface SdkInstallOptionsProps {
  propertyAlias: string;
  onBack: () => void;
}

/** Barra de pestañas de la consola: sin redondeo (lo aporta la ventana), con
 *  la separación por borde en vez del `gap` del `TabsList` genérico. */
const TAB_LIST = 'flex w-full gap-0 rounded-none border-b border-divider bg-background p-0';
const TAB_TRIGGER =
  'group flex items-center gap-2 rounded-none border-r border-border px-4 py-2.5 text-[13px] font-bold tracking-wide text-muted-foreground transition-colors hover:text-foreground data-[state=active]:bg-muted data-[state=active]:text-foreground';
/** El punto dice el estado de la pestaña: verde la activa, rojo la inactiva
 *  (cambia según la ventana activa, pedido explícito del usuario). */
const TAB_DOT =
  'h-2 w-2 shrink-0 rounded-full bg-destructive ring-2 ring-destructive/20 group-data-[state=active]:bg-success group-data-[state=active]:ring-success/20';
const INLINE_CODE =
  'rounded border border-border bg-muted px-1.5 py-0.5 font-mono text-xs text-foreground';
/** Gutter del editor: queda pegado a la izquierda mientras el código (que se
 *  muestra sin envolver, minificado) scrollea en horizontal, con el fondo de la
 *  superficie para taparlo. */
const GUTTER =
  'sticky left-0 mr-3 w-6 shrink-0 select-none border-r border-divider bg-muted pr-2 text-right text-muted-foreground/60';

/**
 * Resaltado de sintaxis para los dos snippets que generamos: comentarios HTML,
 * etiquetas `<script>`/`<link>`, literales, palabras clave y números — cada uno
 * con su token de color (`--code-*`, ver globals.css).
 *
 * Es un resaltado mínimo a propósito (no entra un highlighter nuevo para dos
 * fragmentos que ya conocemos), pero tiene que verse como código de verdad:
 * con todo en `foreground` parecía texto de documento (hallazgo del usuario,
 * 2026-09-18).
 */
const TOKEN_REGEX = new RegExp(
  [
    '(<!--[\\s\\S]*?-->)', // 1 comentario HTML
    '(<\\/?script[^>]*>)', // 2 etiqueta <script>
    '(<link\\b[^>]*>)', // 3 etiqueta <link>
    '("[^"]*"|\'[^\']*\')', // 4 string
    '(\\b(?:function|return|var|let|const|new|this|typeof|if|else|for|while|try|catch|throw|async|await|in|of)\\b)', // 5 palabra clave
    '(\\b\\d+(?:\\.\\d+)?(?:e\\d+)?\\b)', // 6 número
  ].join('|'),
  'g'
);

const TOKEN_CLASS = [
  'italic text-code-comment',
  'font-semibold text-code-tag',
  'font-semibold text-code-tag',
  'text-code-string',
  'text-code-keyword',
  'text-code-number',
];

function highlight(line: string): ReactNode[] {
  const parts: ReactNode[] = [];
  let lastIndex = 0;
  let key = 0;
  for (const match of line.matchAll(TOKEN_REGEX)) {
    const index = match.index ?? 0;
    if (index > lastIndex) parts.push(<span key={key++}>{line.slice(lastIndex, index)}</span>);
    // El primer grupo que participó del match dice qué token es.
    const groupIndex = match.slice(1).findIndex((group) => group !== undefined);
    parts.push(
      <span key={key++} className={TOKEN_CLASS[groupIndex]}>
        {match[0]}
      </span>
    );
    lastIndex = index + match[0].length;
  }
  if (lastIndex < line.length) parts.push(<span key={key++}>{line.slice(lastIndex)}</span>);
  return parts;
}

/** Ventana de código: gutter numerado + el código resaltado.
 *
 *  Se muestra **tal cual se instala** (minificado): cada línea del snippet es
 *  UNA línea del editor (`whitespace-pre`), sin reenvolverla, con scroll
 *  horizontal cuando no entra — envolverla hacía que el script minificado se
 *  leyera como un párrafo de texto. Las barras de scroll quedan ocultas
 *  (pedido explícito), pero se puede desplazar. */
function CodeWindow({ code }: { code: string }) {
  const lines = code.split('\n');
  // El backend no manda salto final; si lo hubiera, no se numera la línea vacía.
  const visible = lines[lines.length - 1] === '' ? lines.slice(0, -1) : lines;
  return (
    <div className="flex flex-col gap-1 overflow-auto p-4 font-mono text-[11px] leading-5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
      {visible.map((line, index) => (
        <div key={index} className="flex">
          <span className={GUTTER}>{index + 1}</span>
          <span className="min-w-0 flex-1 whitespace-pre text-foreground">{highlight(line)}</span>
        </div>
      ))}
    </div>
  );
}

function CopyButton({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      className="w-fit gap-1.5"
      disabled={!text}
      onClick={() => {
        if (!navigator.clipboard) {
          toast.error('No se pudo copiar. Selecciona el texto y cópialo a mano.');
          return;
        }
        navigator.clipboard.writeText(text).then(
          () => {
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
          },
          () => toast.error('No se pudo copiar. Selecciona el texto y cópialo a mano.')
        );
      }}
      aria-label={`Copiar ${label}`}
    >
      {copied ? <Check className="h-3.5 w-3.5" aria-hidden="true" /> : <Copy className="h-3.5 w-3.5" aria-hidden="true" />}
      {copied ? 'Copiado' : 'Copiar'}
    </Button>
  );
}

export function SdkInstallOptions({ propertyAlias, onBack }: SdkInstallOptionsProps) {
  // Por `api` (no un fetch directo) para que el sandbox nunca llegue al backend real.
  const options = useQuery({
    queryKey: ['sdk-install-options', propertyAlias],
    queryFn: () =>
      api.get<{ gtmTagHtml?: string; headSnippet?: string; sdkOrigin?: string | null }>(
        `/properties/${encodeURIComponent(propertyAlias)}/sdk-install-options`
      ),
  });
  const gtmTagHtml = options.data?.gtmTagHtml ?? '';
  const headSnippet = options.data?.headSnippet ?? '';
  const sdkOrigin = options.data?.sdkOrigin ?? null;
  // El botón de copiar vive en el footer y copia el contenido del tab
  // seleccionado (pedido explícito del usuario).
  const [tab, setTab] = useState<'gtm' | 'head'>('gtm');

  return (
    <>
      {/* Header con el ícono de descarga (es una pantalla de instalación) y la
          línea divisoria de borde a borde (referencia: "Detalle de
          Validación"). Nunca se repite el título dentro del cuerpo, y el
          "Volver" vive en el footer. */}
      <DialogHeader icon={Download} variant="neutral" className="-mx-6 mb-0 border-b border-divider px-6 pb-4">
        <DialogTitle>Instalación</DialogTitle>
      </DialogHeader>

      <div className="flex flex-col py-4">
        {options.isError && (
          <div className="mb-3 flex items-center justify-between gap-2" role="alert">
            <p className="text-xs text-destructive">No se pudieron cargar las opciones de instalación.</p>
            <Button type="button" variant="outline" size="sm" onClick={() => void options.refetch()}>
              Reintentar
            </Button>
          </div>
        )}

        {/* La instrucción es dinámica y vive fuera de la ventana, como en el
            mockup — por eso sale del estado del tab y no de un `TabsContent`. */}
        <p className="mb-5 min-h-11 text-sm leading-relaxed text-muted-foreground">
          {tab === 'gtm' ? (
            <>
              En GTM, crea un tag de HTML personalizado, pega este script y dispáralo con el trigger{' '}
              <code className={INLINE_CODE}>&quot;Initialization - All Pages&quot;</code>.
            </>
          ) : (
            <>
              Copia este fragmento de código y pégalo empezando la etiqueta de{' '}
              <code className={INLINE_CODE}>&lt;head&gt;</code> en el código fuente de todas las páginas de tu
              sitio web.
            </>
          )}
        </p>

        <p className="mb-4 text-xs leading-relaxed text-muted-foreground">
          {sdkOrigin ? (
            <>
              El SDK se carga desde <code className={INLINE_CODE}>{sdkOrigin}</code>, el Worker de tu espacio. Si tu sitio tiene una política de
              contenido (CSP), permite esa dirección en <code className={INLINE_CODE}>script-src</code>.
            </>
          ) : (
            'Esta propiedad todavía no tiene un espacio asociado que sirva el SDK. Usa «Sincronizar el SDK» con un espacio activo.'
          )}
        </p>

        <Tabs value={tab} onValueChange={(value) => setTab(value as 'gtm' | 'head')}>
          <div className="flex flex-col overflow-hidden rounded-xl border border-border">
            <TabsList className={TAB_LIST}>
              <TabsTrigger value="gtm" className={TAB_TRIGGER}>
                <span className={TAB_DOT} aria-hidden="true" />
                GTM
              </TabsTrigger>
              <TabsTrigger value="head" className={TAB_TRIGGER}>
                <span className={TAB_DOT} aria-hidden="true" />
                Header
              </TabsTrigger>
            </TabsList>

            <div className="bg-muted">
              <TabsContent value="gtm">
                <CodeWindow code={gtmTagHtml} />
              </TabsContent>
              <TabsContent value="head">
                <CodeWindow code={headSnippet} />
              </TabsContent>
            </div>
          </div>
        </Tabs>
      </div>

      {/* Footer calcado del dialog "Detalle de Validación", con el botón de
          copiar a la derecha copiando el contenido del tab activo. */}
      <div className="-mx-6 -mb-6 flex items-center justify-between border-t border-divider px-6 py-4">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
        >
          <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
          Volver
        </button>
        <CopyButton
          text={tab === 'head' ? headSnippet : gtmTagHtml}
          label={tab === 'head' ? 'el fragmento del head' : 'el tag de GTM'}
        />
      </div>
    </>
  );
}
