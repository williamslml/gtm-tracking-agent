'use client';

/**
 * Campos del formulario guiado del primer mensaje del chat (evento,
 * interacción, páginas y datos a capturar). El estado del formulario vive en
 * `chat-first-message-form.tsx`; acá solo se pinta cada campo y se maneja el
 * estado de UI propio (diálogo abierto, búsqueda).
 */
import { useState, type Dispatch, type ReactNode, type SetStateAction } from 'react';
import { AlertCircle, CheckCircle2, ChevronDown, Plus, Search, X } from 'lucide-react';
import type { KnowledgeEventEntry, KnowledgeEventParameterEntry, KnowledgeParameterEntry } from '../hooks/use-knowledge';
import { INTERACTION_TYPE_OPTIONS, isValidPageUrl } from '../lib/chat-first-message';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { Label } from './ui/label';
import { Checkbox } from './ui/checkbox';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from './ui/dialog';

/** Prefijo fijo y no editable de cada URL de página (pedido explícito). */
export const PAGE_PROTOCOL = 'https://';

/** Lista con scroll fino de los diálogos de selección. */
export const DIALOG_LIST_SCROLL_CLASS =
  'overflow-x-hidden overflow-y-auto [scrollbar-color:oklch(var(--border))_transparent] [scrollbar-width:thin] [&::-webkit-scrollbar]:w-1.5 [&::-webkit-scrollbar-thumb]:rounded-full [&::-webkit-scrollbar-thumb]:bg-border [&::-webkit-scrollbar-track]:bg-transparent';

/** Botón que abre cada diálogo de selección del formulario. */
export const PICKER_TRIGGER_CLASS =
  'flex h-10 items-center justify-between rounded-lg border border-border bg-background px-3 text-sm text-foreground';

/**
 * El número decorativo va AFUERA del `<label>` (nunca como hijo) — un
 * `<label for>` asocia texto accesible por su `textContent` completo, así
 * que si el número quedara adentro (aunque `aria-hidden`) `getByLabelText`
 * dejaría de encontrar el campo por el texto visible ("1Evento" en vez de
 * "Evento").
 */
export function FieldLabel({ number, htmlFor, children }: { number: number; htmlFor?: string; children: ReactNode }) {
  return (
    <div className="flex items-center gap-2">
      <span
        aria-hidden="true"
        className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-primary/15 text-[11px] font-bold text-primary"
      >
        {number}
      </span>
      <Label htmlFor={htmlFor} className="text-[13px] font-bold uppercase tracking-wide text-foreground/70">
        {children}
      </Label>
    </div>
  );
}

/** Campo 1: evento de la base de conocimiento (elección única, con búsqueda). */
export function EventPickerField({
  events,
  selectedEventId,
  onChoose,
}: {
  events: KnowledgeEventEntry[];
  selectedEventId: string;
  onChoose: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const selectedEventLabel = events.find((event) => event.id === selectedEventId)?.name;
  const filteredEvents = events.filter((event) => event.name.toLowerCase().includes(search.trim().toLowerCase()));

  function chooseEvent(id: string) {
    onChoose(id);
    setOpen(false);
    setSearch('');
  }

  return (
    <div className="flex flex-col gap-2">
      <FieldLabel number={1} htmlFor="first-message-event">
        Evento
      </FieldLabel>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (!next) setSearch('');
        }}
      >
        <DialogTrigger asChild>
          <button type="button" id="first-message-event" className={PICKER_TRIGGER_CLASS}>
            <span className={selectedEventLabel ? undefined : 'text-muted-foreground'}>
              {selectedEventLabel ?? 'Elige un evento de la lista'}
            </span>
            <ChevronDown className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
          </button>
        </DialogTrigger>
        <DialogContent aria-describedby={undefined}>
          <DialogHeader>
            <DialogTitle>Elige el evento</DialogTitle>
          </DialogHeader>
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
            <Input
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Buscar evento"
              aria-label="Buscar evento"
              className="h-9 rounded-lg bg-background pl-9"
            />
          </div>
          <div className={`flex max-h-72 flex-col gap-0.5 pr-1 ${DIALOG_LIST_SCROLL_CLASS}`}>
            {filteredEvents.length === 0 ? (
              <p className="px-2 py-2 text-xs text-muted-foreground">Ningún evento coincide con la búsqueda.</p>
            ) : (
              filteredEvents.map((event) => (
                // Mismo marcador que el resto del formulario para que se
                // vea cuál está elegido (elección única).
                <label key={event.id} className="flex min-w-0 items-start gap-2.5 rounded-lg px-2 py-1.5 hover:bg-muted">
                  <Checkbox
                    className="mt-0.5"
                    checked={selectedEventId === event.id}
                    onCheckedChange={() => chooseEvent(event.id)}
                    aria-label={event.name}
                  />
                  <span className="flex min-w-0 flex-col gap-0.5">
                    <span className="min-w-0 break-words font-medium text-foreground">{event.name}</span>
                    {event.description && (
                      <span className="min-w-0 break-words text-xs text-muted-foreground">{event.description}</span>
                    )}
                  </span>
                </label>
              ))
            )}
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

/** Campo 3: tipo de interacción (elección única). */
export function InteractionPickerField({ value, onChange }: { value: string; onChange: (option: string) => void }) {
  const [open, setOpen] = useState(false);

  function chooseInteractionType(option: string) {
    onChange(option);
    setOpen(false);
  }

  return (
    <div className="flex flex-col gap-2">
      <FieldLabel number={3} htmlFor="first-message-interaction">
        Interacción
      </FieldLabel>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogTrigger asChild>
          <button type="button" id="first-message-interaction" className={PICKER_TRIGGER_CLASS}>
            <span className={value ? undefined : 'text-muted-foreground'}>{value || 'Elige el tipo de interacción'}</span>
            <ChevronDown className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
          </button>
        </DialogTrigger>
        <DialogContent aria-describedby={undefined}>
          <DialogHeader>
            <DialogTitle>Interacción</DialogTitle>
          </DialogHeader>
          <div className="flex flex-col gap-0.5">
            {INTERACTION_TYPE_OPTIONS.map((option) => (
              // Mismo marcador que el resto de los desplegables del
              // formulario (`Checkbox`) para que se vea cuál está elegido —
              // la elección sigue siendo única: marcar una reemplaza la
              // anterior (pedido explícito del usuario, 2026-09-18).
              <label key={option} className="flex items-center gap-2.5 rounded-lg px-2 py-1.5 text-sm hover:bg-muted">
                <Checkbox
                  checked={value === option}
                  onCheckedChange={() => chooseInteractionType(option)}
                  aria-label={option}
                />
                <span className="min-w-0 break-words text-left text-foreground">{option}</span>
              </label>
            ))}
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

/** Campo 4: una o más URLs de página, con el prefijo `https://` fijo. */
export function PageUrlsField({
  pages,
  onChangeAt,
  onAdd,
  onRemoveAt,
  repeatsAcrossPages,
  onRepeatsAcrossPagesChange,
}: {
  pages: string[];
  onChangeAt: (index: number, value: string) => void;
  onAdd: () => void;
  onRemoveAt: (index: number) => void;
  repeatsAcrossPages: boolean;
  onRepeatsAcrossPagesChange: (value: boolean) => void;
}) {
  return (
    <div className="flex flex-col gap-2">
      <FieldLabel number={4} htmlFor="first-message-page-0">
        Página
      </FieldLabel>
      <div className="flex flex-col gap-2">
        {pages.map((suffix, index) => {
          const trimmed = suffix.trim();
          const valid = trimmed.length > 0 && isValidPageUrl(`${PAGE_PROTOCOL}${trimmed}`);
          const invalid = trimmed.length > 0 && !valid;
          return (
            <div key={index} className="flex items-center gap-2">
              <div
                className="flex h-10 flex-1 items-center overflow-hidden rounded-lg border border-border bg-background focus-within:ring-2 focus-within:ring-ring"
                aria-invalid={invalid}
              >
                <span
                  className="flex h-full shrink-0 select-none items-center border-r border-border bg-muted px-2.5 text-sm text-muted-foreground"
                  aria-hidden="true"
                >
                  {PAGE_PROTOCOL}
                </span>
                <input
                  id={`first-message-page-${index}`}
                  value={suffix}
                  onChange={(event) => onChangeAt(index, event.target.value)}
                  placeholder="tu-sitio.com/"
                  aria-label={index === 0 ? 'Página' : `Página adicional ${index + 1}`}
                  className="h-full flex-1 bg-transparent px-2 text-sm text-foreground outline-none placeholder:text-muted-foreground"
                />
                <span className="flex h-full w-8 shrink-0 items-center justify-center">
                  {valid && <CheckCircle2 className="h-4 w-4 text-success" aria-hidden="true" />}
                  {invalid && <AlertCircle className="h-4 w-4 text-destructive" aria-hidden="true" />}
                </span>
                {index === pages.length - 1 && (
                  <button
                    type="button"
                    onClick={onAdd}
                    className="flex h-full shrink-0 items-center gap-1 border-l border-border bg-primary/10 px-3 text-xs font-semibold text-primary hover:bg-primary/15"
                  >
                    <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                    Agregar
                  </button>
                )}
              </div>
              {index !== pages.length - 1 && (
                <button
                  type="button"
                  onClick={() => onRemoveAt(index)}
                  aria-label="Quitar esta URL"
                  className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground"
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                </button>
              )}
            </div>
          );
        })}
        <label className="flex items-center gap-2 text-xs text-muted-foreground">
          <Checkbox
            checked={repeatsAcrossPages}
            onCheckedChange={(checked) => onRepeatsAcrossPagesChange(checked === true)}
          />
          Esta página se repite en varias similares
        </label>
      </div>
    </div>
  );
}

/** Campo 6: datos a capturar, con un valor fijo opcional por parámetro. */
export function ParametersPickerField({
  parameterOptions,
  hasSelectedEvent,
  checkedParams,
  setCheckedParams,
  fixedValues,
  setFixedValues,
}: {
  parameterOptions: Array<KnowledgeParameterEntry | KnowledgeEventParameterEntry>;
  hasSelectedEvent: boolean;
  checkedParams: Record<string, boolean>;
  setCheckedParams: Dispatch<SetStateAction<Record<string, boolean>>>;
  fixedValues: Record<string, string>;
  setFixedValues: Dispatch<SetStateAction<Record<string, string>>>;
}) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const checkedParameterCount = parameterOptions.filter((parameter) => checkedParams[parameter.id]).length;
  const filteredParameterOptions = parameterOptions.filter((parameter) =>
    parameter.name.toLowerCase().includes(search.trim().toLowerCase())
  );

  return (
    <div className="flex flex-col gap-2">
      <FieldLabel number={6} htmlFor="first-message-parameters">
        Datos a capturar
      </FieldLabel>
      {parameterOptions.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          {hasSelectedEvent ? 'Este evento no tiene parámetros definidos.' : 'Todavía no hay parámetros definidos.'}
        </p>
      ) : (
        <Dialog
          open={open}
          onOpenChange={(next) => {
            setOpen(next);
            if (!next) setSearch('');
          }}
        >
          <DialogTrigger asChild>
            <button type="button" id="first-message-parameters" className={PICKER_TRIGGER_CLASS}>
              <span className={checkedParameterCount === 0 ? 'text-muted-foreground' : undefined}>
                {checkedParameterCount === 0
                  ? 'Elige los datos a capturar'
                  : `${checkedParameterCount} dato${checkedParameterCount === 1 ? '' : 's'} seleccionado${checkedParameterCount === 1 ? '' : 's'}`}
              </span>
              <ChevronDown className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
            </button>
          </DialogTrigger>
          <DialogContent aria-describedby={undefined}>
            <DialogHeader>
              <DialogTitle>Elige los datos a capturar</DialogTitle>
            </DialogHeader>
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
              <Input
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="Buscar dato"
                aria-label="Buscar dato a capturar"
                className="h-9 rounded-lg bg-background pl-9"
              />
            </div>
            <div className={`flex max-h-72 flex-col gap-0.5 pr-1 ${DIALOG_LIST_SCROLL_CLASS}`}>
              {filteredParameterOptions.length === 0 ? (
                <p className="px-2 py-2 text-xs text-muted-foreground">Ningún dato coincide con la búsqueda.</p>
              ) : (
                filteredParameterOptions.map((parameter) => (
                  <div key={parameter.id} className="flex flex-col gap-1.5 rounded-lg px-2 py-1.5 hover:bg-muted">
                    <label className="flex items-start gap-2.5 text-sm">
                      <Checkbox
                        className="mt-0.5"
                        checked={checkedParams[parameter.id] ?? false}
                        disabled={'isOptional' in parameter && !parameter.isOptional}
                        onCheckedChange={(checked) =>
                          setCheckedParams((prev) => ({ ...prev, [parameter.id]: checked === true }))
                        }
                        aria-label={`Capturar ${parameter.name}`}
                      />
                      <span className="flex min-w-0 flex-col gap-0.5">
                        <span className="break-words font-medium text-foreground">{parameter.name}</span>
                        {parameter.description && (
                          <span className="break-words text-xs text-muted-foreground">{parameter.description}</span>
                        )}
                      </span>
                    </label>
                    {checkedParams[parameter.id] && (
                      <Input
                        value={fixedValues[parameter.id] ?? ''}
                        onChange={(event) => setFixedValues((prev) => ({ ...prev, [parameter.id]: event.target.value }))}
                        placeholder="Si siempre es el mismo valor, escríbelo aquí (opcional)"
                        aria-label={`Valor fijo de ${parameter.name}`}
                        className="ml-7 h-8 rounded-md bg-background text-xs"
                      />
                    )}
                  </div>
                ))
              )}
            </div>
            <Button type="button" className="mt-2 w-full" onClick={() => setOpen(false)}>
              Listo
            </Button>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}
