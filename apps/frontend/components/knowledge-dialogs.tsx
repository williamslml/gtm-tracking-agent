'use client';

/**
 * Diálogos para crear y editar eventos y parámetros del Knowledge.
 */
import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { ArrowLeft, Plus } from 'lucide-react';
import { useCreateKnowledgeParameter, useUpdateKnowledgeParameter, useAddEventParameter, useRemoveEventParameter, useSetEventParameterOptional, type KnowledgeEntry, type KnowledgeEventEntry, type KnowledgeParameterEntry, type ParameterType } from '../hooks/use-knowledge';
import { PARAMETER_TYPE_LABEL, PARAMETER_TYPE_OPTIONS } from '../lib/knowledge-parameter-type';
import { Badge } from './ui/badge';
import { Button } from './ui/button';
import { Checkbox } from './ui/checkbox';
import { Input } from './ui/input';
import { Label } from './ui/label';
import { Textarea } from './ui/textarea';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './ui/select';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from './ui/dialog';

const DESCRIPTION_MAX_LENGTH = 50;

/** ¿Ya existe otra fila con el mismo nombre (case-insensitive)? Mismo criterio que `assertNoDuplicateName` del backend — el chequeo acá es solo UX EN VIVO, el backend lo repite y es la fuente real de verdad. */
function findDuplicateName(name: string, entries: KnowledgeEntry[], excludeId: string | undefined): boolean {
  const normalized = name.trim().toLowerCase();
  if (!normalized) return false;
  return entries.some((entry) => entry.id !== excludeId && entry.name.trim().toLowerCase() === normalized);
}

/** Descripción con altura automática (nunca fija: ni corta texto largo ni deja espacio vacío con texto corto) + contador de caracteres (`DESCRIPTION_MAX_LENGTH`) — construido sobre el `Textarea` existente, sin librerías nuevas. */
function AutoResizeDescription({
  id,
  value,
  onChange,
  placeholder,
  disabled,
}: {
  id: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  disabled?: boolean;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
  }, [value]);

  return (
    <div className="flex flex-col gap-1">
      <Textarea
        id={id}
        ref={ref}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
        disabled={disabled}
        maxLength={DESCRIPTION_MAX_LENGTH}
        className="resize-none overflow-hidden"
      />
      <p className="text-right text-xs text-muted-foreground">
        {value.length}/{DESCRIPTION_MAX_LENGTH}
      </p>
    </div>
  );
}

/**
 * Nombre + Descripción del evento, en UN SOLO dialog (pedido explícito: "no
 * debe salir popup tras otro popup, debe ser el mismo popup nada más, que
 * te permita retroceder") — el picker de parámetros es una SEGUNDA VISTA
 * del mismo `DialogContent`, no un dialog anidado. Se entra con el botón
 * "Agregar" (solo al editar un evento ya existente, recién ahí hay un `id`
 * real para asociar) y se vuelve con la flecha de "Volver". El picker es de
 * SOLO SELECCIÓN — crear un parámetro nuevo vive en la lista de Parámetros,
 * no acá.
 *
 * `readOnly` (bloqueado no significa invisible): true para quien no es
 * admin de la organización, o para cualquiera viendo un evento
 * `protectionLevel: 'ecommerce'` — en ambos casos se puede seguir viendo
 * nombre/descripción/parámetros asociados, pero sin ningún campo editable
 * ni botón de guardar/agregar parámetro. Nunca un texto tipo "Vista de solo
 * lectura" — el candado de la fila y la ausencia de esos controles ya lo
 * comunican.
 */
export function EventDialog({
  open,
  onOpenChange,
  editingEvent,
  allEvents,
  allParameters,
  onSubmit,
  isPending,
  readOnly,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  editingEvent: KnowledgeEventEntry | null;
  allEvents: KnowledgeEventEntry[];
  allParameters: KnowledgeParameterEntry[];
  onSubmit: (form: { name: string; description: string }) => void;
  isPending: boolean;
  readOnly: boolean;
}) {
  const addLink = useAddEventParameter();
  const removeLink = useRemoveEventParameter();
  const setOptional = useSetEventParameterOptional();
  const [name, setName] = useState(editingEvent?.name ?? '');
  const [description, setDescription] = useState(editingEvent?.description ?? '');
  const [view, setView] = useState<'form' | 'picker'>('form');

  // El formulario se resincroniza con qué evento se está editando (o vacío
  // para alta) — `open` es controlado desde afuera, así que `onOpenChange`
  // de Radix no alcanza para esto: solo dispara ante una interacción DENTRO
  // del dialog, nunca cuando el prop `open` cambia por fuera. Depende de
  // `editingEvent?.id`/`name`/`description` (primitivos), NUNCA del objeto
  // `editingEvent` entero: como ahora viene recalculado en cada render
  // desde la query (para que el picker refleje asociaciones nuevas sin
  // reabrir el dialog), su referencia cambia en cada refetch — si este
  // efecto dependiera del objeto completo, se dispararía de nuevo con cada
  // tilde de checkbox.
  useEffect(() => {
    if (open) {
      setName(editingEvent?.name ?? '');
      setDescription(editingEvent?.description ?? '');
    }
  }, [open, editingEvent?.id, editingEvent?.name, editingEvent?.description]);

  // La vista solo vuelve a "form" cuando el dialog se ABRE de nuevo (nunca
  // en cada refetch de fondo mientras se está en la vista del picker
  // tildando checkboxes — si no, cada tilde te sacaría de esa vista sola).
  useEffect(() => {
    if (open) setView('form');
  }, [open]);

  const isDuplicate = findDuplicateName(name, allEvents, editingEvent?.id);

  function handleSubmit() {
    if (!name.trim() || !description.trim() || isDuplicate) return;
    onSubmit({ name: name.trim(), description: description.trim() });
  }

  function handleToggleParameter(parameter: KnowledgeParameterEntry, checked: boolean) {
    if (!editingEvent) return;
    if (checked) {
      addLink.mutate(
        { eventId: editingEvent.id, parameterId: parameter.id },
        { onError: (err) => toast.error(err instanceof Error ? err.message : 'No se pudo asociar el parámetro.') }
      );
    } else {
      removeLink.mutate(
        { eventId: editingEvent.id, parameterId: parameter.id },
        { onError: (err) => toast.error(err instanceof Error ? err.message : 'No se pudo desasociar el parámetro.') }
      );
    }
  }

  function handleToggleOptional(parameterId: string, isOptional: boolean) {
    if (!editingEvent) return;
    setOptional.mutate(
      { eventId: editingEvent.id, parameterId, isOptional },
      { onError: (err) => toast.error(err instanceof Error ? err.message : 'No se pudo actualizar el parámetro.') }
    );
  }

  const linkedParameters = new Map((editingEvent?.parameters ?? []).map((p) => [p.id, p]));
  // Mientras se guarda un cambio, un segundo clic mandaba la misma operación otra vez.
  const linkBusy = addLink.isPending || removeLink.isPending || setOptional.isPending;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className={view === 'picker' ? 'max-h-[85vh] overflow-y-auto' : undefined}>
        {view === 'picker' && editingEvent ? (
          <>
            <DialogHeader>
              <div className="flex items-center gap-1.5">
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="-ml-2 h-7 w-7"
                  aria-label="Volver"
                  onClick={() => setView('form')}
                >
                  <ArrowLeft className="h-4 w-4" aria-hidden="true" />
                </Button>
                <DialogTitle>Parámetros</DialogTitle>
              </div>
              <DialogDescription>Elige cuáles le corresponden a este evento.</DialogDescription>
            </DialogHeader>
            {allParameters.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                Todavía no hay ningún parámetro. Se crean desde la lista de Parámetros.
              </p>
            ) : (
              <div className="flex flex-col gap-1.5">
                {allParameters.map((parameter) => {
                  const linked = linkedParameters.get(parameter.id);
                  return (
                    <div key={parameter.id} className="flex items-start gap-2 rounded-md border border-border p-2">
                      <Checkbox
                        className="mt-0.5"
                        checked={linked !== undefined}
                        disabled={linkBusy}
                        onCheckedChange={(checked) => handleToggleParameter(parameter, checked === true)}
                        aria-label={`Asociar ${parameter.name} a este evento`}
                      />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span className="text-sm font-medium text-foreground">{parameter.name}</span>
                          {parameter.type && <Badge>{PARAMETER_TYPE_LABEL[parameter.type]}</Badge>}
                        </div>
                        <p className="text-xs text-muted-foreground">{parameter.description}</p>
                      </div>
                      <label className="flex shrink-0 items-center gap-1.5 pt-0.5 text-xs text-muted-foreground">
                        <Checkbox
                          disabled={linked === undefined || linkBusy}
                          checked={linked?.isOptional ?? false}
                          onCheckedChange={(checked) => handleToggleOptional(parameter.id, checked === true)}
                          aria-label={`${parameter.name} es opcional para este evento`}
                        />
                        Opcional
                      </label>
                    </div>
                  );
                })}
              </div>
            )}
          </>
        ) : (
          <>
            <DialogHeader>
              <DialogTitle>{readOnly ? 'Detalle del evento' : editingEvent ? 'Editar evento' : 'Agregar evento'}</DialogTitle>
              <DialogDescription>
                {readOnly
                  ? 'Solo un administrador de la organización puede editarlo.'
                  : 'El chat lo usa como referencia para todas las propiedades de la organización.'}
              </DialogDescription>
            </DialogHeader>
            <div className="flex flex-col gap-3">
              <div className="flex flex-col gap-1">
                <Label htmlFor="knowledge-event-name">Nombre</Label>
                <Input
                  id="knowledge-event-name"
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  placeholder="Ej: purchase"
                  disabled={readOnly}
                />
                {!readOnly && isDuplicate && (
                  <p className="text-xs text-destructive">Ya existe un evento llamado "{name.trim()}".</p>
                )}
              </div>
              <div className="flex flex-col gap-1">
                <Label htmlFor="knowledge-event-description">Descripción</Label>
                <AutoResizeDescription
                  id="knowledge-event-description"
                  value={description}
                  onChange={setDescription}
                  placeholder="Cuándo se dispara este evento"
                  disabled={readOnly}
                />
              </div>
              {editingEvent && (
                <div className="flex flex-col gap-2 border-t border-divider pt-3">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Label>Parámetros</Label>
                      <Badge>{editingEvent.parameters.length}</Badge>
                    </div>
                    {!readOnly && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="gap-1.5"
                        onClick={() => setView('picker')}
                      >
                        <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                        Agregar
                      </Button>
                    )}
                  </div>
                  {editingEvent.parameters.length === 0 ? (
                    <p className="text-xs text-muted-foreground">Todavía no tiene ningún parámetro asociado.</p>
                  ) : (
                    <div className="flex flex-wrap gap-1">
                      {editingEvent.parameters.map((parameter) => (
                        <Badge key={parameter.id}>
                          {parameter.name}
                          {parameter.isOptional ? ' (opcional)' : ''}
                        </Badge>
                      ))}
                    </div>
                  )}
                </div>
              )}
              {!readOnly && (
                <Button
                  onClick={handleSubmit}
                  disabled={isPending || !name.trim() || !description.trim() || isDuplicate}
                >
                  {editingEvent ? 'Guardar cambios' : 'Agregar'}
                </Button>
              )}
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

// Radix `Select` no admite un `Item` con `value=""` — mismo gotcha ya
// encontrado en catalog-panel.tsx (`ALL_VALUE`). Este sentinel representa
// "Sin definir" y se traduce a `null` antes de mandar el request.
const NO_TYPE_VALUE = '__undefined__';

/**
 * Alta o edición de un parámetro GLOBAL, desde la lista de Parámetros
 * (nunca desde el popup de un evento). `readOnly`: true para quien no es
 * admin de la organización, o para cualquiera viendo un parámetro
 * `protectedForEcommerce` — en ambos casos se puede seguir viendo
 * nombre/descripción/tipo, sin ningún campo editable ni botón de guardar.
 * Nunca un texto tipo "Vista de solo lectura" — el candado de la fila y la
 * ausencia de esos controles ya lo comunican.
 */
export function ParameterDialog({
  open,
  onOpenChange,
  editingParameter,
  existingEntries,
  onSaved,
  readOnly,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  editingParameter: KnowledgeParameterEntry | null;
  existingEntries: KnowledgeParameterEntry[];
  onSaved: () => void;
  readOnly: boolean;
}) {
  const createParameter = useCreateKnowledgeParameter();
  const updateParameter = useUpdateKnowledgeParameter();
  const [name, setName] = useState(editingParameter?.name ?? '');
  const [description, setDescription] = useState(editingParameter?.description ?? '');
  const [type, setType] = useState<ParameterType | null>(editingParameter?.type ?? null);

  // El formulario se resincroniza con qué parámetro se está editando (o vacío
  // para alta) — `open` es controlado desde afuera, así que `onOpenChange` de
  // Radix no alcanza para esto: solo dispara ante una interacción DENTRO del
  // dialog, nunca cuando el prop `open` cambia por fuera. Depende de
  // `editingParameter?.name`/`description`/`type` (primitivos), NUNCA del
  // objeto `editingParameter` entero: como viene recalculado en cada render
  // desde la query, su referencia cambia en cada refetch — si este efecto
  // dependiera del objeto completo, se dispararía de nuevo con cada refetch
  // de fondo y cambiaría/corroería lo que el usuario ya está tipeando en el
  // formulario abierto (mismo patrón documentado en EventDialog).
  useEffect(() => {
    if (open) {
      setName(editingParameter?.name ?? '');
      setDescription(editingParameter?.description ?? '');
      setType(editingParameter?.type ?? null);
    }
  }, [open, editingParameter?.name, editingParameter?.description, editingParameter?.type]);

  const isDuplicate = findDuplicateName(name, existingEntries, editingParameter?.id);
  const isPending = createParameter.isPending || updateParameter.isPending;

  function handleSubmit() {
    if (!name.trim() || !description.trim() || isDuplicate) return;
    const form = { name: name.trim(), description: description.trim(), type };
    if (editingParameter) {
      updateParameter.mutate(
        { id: editingParameter.id, ...form },
        {
          onSuccess: () => {
            toast.success(`Se actualizó el parámetro "${form.name}".`);
            onSaved();
          },
          onError: (err) => toast.error(err instanceof Error ? err.message : 'No se pudo editar el parámetro.'),
        }
      );
    } else {
      createParameter.mutate(form, {
        onSuccess: () => {
          toast.success(`Se agregó el parámetro "${form.name}".`);
          onSaved();
        },
        onError: (err) => toast.error(err instanceof Error ? err.message : 'No se pudo agregar el parámetro.'),
      });
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{readOnly ? 'Detalle del parámetro' : editingParameter ? 'Editar parámetro' : 'Agregar parámetro'}</DialogTitle>
          <DialogDescription>
            {readOnly
              ? 'Solo un administrador de la organización puede editarlo.'
              : 'Se puede reusar en cualquier evento de la organización.'}
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-3">
          <div className="flex flex-col gap-1">
            <Label htmlFor="knowledge-parameter-name">Nombre</Label>
            <Input
              id="knowledge-parameter-name"
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="Ej: value"
              disabled={readOnly}
            />
            {!readOnly && isDuplicate && (
              <p className="text-xs text-destructive">Ya existe un parámetro llamado "{name.trim()}".</p>
            )}
          </div>
          <div className="flex flex-col gap-1">
            <Label htmlFor="knowledge-parameter-type">Tipo</Label>
            <Select
              value={type ?? NO_TYPE_VALUE}
              onValueChange={(value) => setType(value === NO_TYPE_VALUE ? null : (value as ParameterType))}
              disabled={readOnly}
            >
              <SelectTrigger id="knowledge-parameter-type">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={NO_TYPE_VALUE}>Sin definir</SelectItem>
                {PARAMETER_TYPE_OPTIONS.map((option) => (
                  <SelectItem key={option} value={option}>
                    {PARAMETER_TYPE_LABEL[option]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="flex flex-col gap-1">
            <Label htmlFor="knowledge-parameter-description">Descripción</Label>
            <AutoResizeDescription
              id="knowledge-parameter-description"
              value={description}
              onChange={setDescription}
              placeholder="Qué representa y en qué formato va"
              disabled={readOnly}
            />
          </div>
          {!readOnly && (
            <Button onClick={handleSubmit} disabled={isPending || !name.trim() || !description.trim() || isDuplicate}>
              {editingParameter ? 'Guardar cambios' : 'Agregar'}
            </Button>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
