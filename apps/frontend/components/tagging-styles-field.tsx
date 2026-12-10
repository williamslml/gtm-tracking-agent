'use client';

/**
 * Formas de etiquetar de una propiedad: el código de seguimiento propio, las
 * etiquetas directas de Tag Manager (activadores de clic, formulario, scroll…)
 * o las dos, eligiendo por evento. Se usa en el detalle de la propiedad (web)
 * y en el diálogo «Etiquetado» de escritorio.
 *
 * Al editar muestra cómo está etiquetado hoy el contenedor (solo lectura) y
 * ofrece aplicar esa sugerencia; nunca la aplica sola.
 */
import { useEffect, useId, useState } from 'react';
import { toast } from 'sonner';
import { Pencil } from 'lucide-react';
import { useTaggingStyleSuggestion, useUpdatePropertyTaggingStyles } from '../hooks/use-property-lifecycle';
import { APP_NAME } from '../lib/app-name';
import { errorMessage } from '../lib/error-message';
import type { GtmProperty, TaggingStyle } from '../lib/types';
import { Button } from './ui/button';
import { Checkbox } from './ui/checkbox';
import { Label } from './ui/label';

export const STYLE_ORDER: TaggingStyle[] = ['sdk', 'native'];

export const STYLE_COPY: Record<TaggingStyle, { label: string; help: string }> = {
  sdk: {
    label: `SDK de ${APP_NAME}`,
    help: `El evento se registra con el script de ${APP_NAME} y desde ahí se envía a cada plataforma.`,
  },
  native: {
    label: 'Nativo de GTM',
    help: 'El tag de cada plataforma se dispara con triggers de GTM: clics, formularios, visibilidad o scroll.',
  },
};

export function describeTaggingStyles(styles: readonly TaggingStyle[]): string {
  if (styles.length === 2) return 'Ambos';
  return STYLE_COPY[styles[0] ?? 'sdk'].label;
}

function sameStyles(a: readonly TaggingStyle[], b: readonly TaggingStyle[]): boolean {
  return a.length === b.length && a.every((style) => b.includes(style));
}

export function TaggingStylesField({
  alias,
  styles,
  canEdit,
  onSaved,
}: {
  alias: string;
  styles: TaggingStyle[];
  canEdit: boolean;
  onSaved?: (property: GtmProperty) => void;
}) {
  const [isEditing, setIsEditing] = useState(false);
  const [selected, setSelected] = useState<TaggingStyle[]>(styles);
  const update = useUpdatePropertyTaggingStyles();
  const suggestion = useTaggingStyleSuggestion(isEditing ? alias : null);
  const fieldId = useId();

  // Clave de texto: un arreglo nuevo con los mismos estilos no reinicia la edición.
  const stylesKey = styles.join(',');
  useEffect(() => {
    setSelected(stylesKey.split(',').filter((style): style is TaggingStyle => style === 'sdk' || style === 'native'));
    setIsEditing(false);
  }, [alias, stylesKey]);

  function toggle(style: TaggingStyle, checked: boolean) {
    setSelected((current) =>
      STYLE_ORDER.filter((candidate) => (candidate === style ? checked : current.includes(candidate)))
    );
  }

  function save() {
    update.mutate(
      { alias, styles: selected },
      {
        onSuccess: (property) => {
          toast.success('Se guardó el estilo de etiquetado.');
          setIsEditing(false);
          onSaved?.(property);
        },
        onError: (error) => toast.error(errorMessage(error, 'No se pudo guardar el estilo de etiquetado.')),
      }
    );
  }

  const removesSdk = styles.includes('sdk') && !selected.includes('sdk');
  const addsSdk = !styles.includes('sdk') && selected.includes('sdk');
  const suggested = suggestion.data?.suggestedStyles;

  return (
    <div className="flex flex-col gap-1">
      <span id={`${fieldId}-title`} className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
        Estilo de etiquetado
      </span>
      {!isEditing ? (
        <div className="flex items-center gap-2">
          <span>{describeTaggingStyles(styles)}</span>
          {canEdit && (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="h-6 w-6 shrink-0"
              onClick={() => setIsEditing(true)}
              aria-label="Editar el estilo de etiquetado"
            >
              <Pencil className="h-3.5 w-3.5" />
            </Button>
          )}
        </div>
      ) : (
        <fieldset aria-labelledby={`${fieldId}-title`} className="flex flex-col gap-3" disabled={update.isPending}>
          {STYLE_ORDER.map((style) => (
            <div key={style} className="flex items-start gap-2">
              <Checkbox
                id={`${fieldId}-${style}`}
                checked={selected.includes(style)}
                onCheckedChange={(checked) => toggle(style, checked === true)}
                aria-describedby={`${fieldId}-${style}-help`}
                className="mt-0.5"
              />
              <div className="flex flex-col gap-0.5">
                <Label htmlFor={`${fieldId}-${style}`}>{STYLE_COPY[style].label}</Label>
                <span id={`${fieldId}-${style}-help`} className="text-xs text-muted-foreground">
                  {STYLE_COPY[style].help}
                </span>
              </div>
            </div>
          ))}
          {selected.length === 2 && (
            <p className="text-xs text-muted-foreground">
              Con ambos, cada evento se arma como los parecidos que ya existen en la propiedad. Si no hay ninguno, el chat te pregunta una vez.
            </p>
          )}
          {selected.length === 0 && (
            <p role="alert" className="text-xs text-destructive">
              Elige al menos un estilo de etiquetado.
            </p>
          )}
          {addsSdk && (
            <p className="text-xs text-muted-foreground">
              Si esta propiedad tiene el rol constructor, {APP_NAME} instala y publica su SDK al guardar.
            </p>
          )}
          {removesSdk && (
            <p className="text-xs text-muted-foreground">
              {APP_NAME} dejará de instalar su SDK en esta propiedad. Lo que ya está publicado no cambia.
            </p>
          )}
          <div aria-live="polite" className="rounded-lg border border-border bg-muted/40 p-3 text-xs">
            {suggestion.isPending && <span className="text-muted-foreground">Revisando lo publicado en GTM…</span>}
            {suggestion.isError && (
              <span className="text-muted-foreground">No se pudo revisar lo publicado en GTM. Puedes elegir igual.</span>
            )}
            {suggestion.data && !suggestion.data.liveVersionRead && (
              <span className="text-muted-foreground">Todavía no hay una versión publicada para comparar.</span>
            )}
            {suggestion.data?.liveVersionRead && suggested && (
              <div className="flex flex-col gap-2">
                <span>
                  Lo publicado tiene {suggestion.data.sdkEventCount}{' '}
                  {suggestion.data.sdkEventCount === 1 ? 'evento' : 'eventos'} con el SDK y{' '}
                  {suggestion.data.nativeEventCount}{' '}
                  {suggestion.data.nativeEventCount === 1 ? 'tag nativo' : 'tags nativos'}. Sugerencia:{' '}
                  {describeTaggingStyles(suggested).toLowerCase()}.
                </span>
                {!sameStyles(suggested, selected) && (
                  <Button type="button" size="sm" variant="outline" className="self-start" onClick={() => setSelected(suggested)}>
                    Usar la sugerencia
                  </Button>
                )}
              </div>
            )}
          </div>
          <div className="flex items-center justify-end gap-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => {
                setSelected(styles);
                setIsEditing(false);
              }}
            >
              Cancelar
            </Button>
            <Button type="button" size="sm" onClick={save} disabled={selected.length === 0 || sameStyles(selected, styles)}>
              {update.isPending ? 'Guardando…' : 'Guardar'}
            </Button>
          </div>
        </fieldset>
      )}
    </div>
  );
}
