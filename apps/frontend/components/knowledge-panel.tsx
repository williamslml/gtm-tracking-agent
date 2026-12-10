'use client';

import { Suspense, useState } from 'react';
import { toast } from 'sonner';
import { AlertTriangle, Lock, Pencil, Plus, Search, SearchX, Trash2, Variable, Zap } from 'lucide-react';
import { useIsOrgAdmin } from '../hooks/use-is-org-admin';
import { cn } from '../lib/utils';
import { useKnowledge, useCreateKnowledgeEvent, useUpdateKnowledgeEvent, useDeleteKnowledgeEvent, useDeleteKnowledgeParameter, type KnowledgeEventEntry, type KnowledgeEventProtectionLevel, type KnowledgeParameterEntry } from '../hooks/use-knowledge';
import { EVENT_PROTECTION_LABEL } from '../lib/knowledge-event-type';
import { Badge } from './ui/badge';
import { Button } from './ui/button';
import { Card } from './ui/card';
import { Input } from './ui/input';
import { Tabs, TabsContent, TabsList, TabsTrigger } from './ui/tabs';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from './ui/alert-dialog';
import { PageContainer, PageHeader, PageSkeleton } from './page-layout';
import { ErrorState } from './error-state';
import { EmptyState } from './empty-state';
import { EventDialog, ParameterDialog } from './knowledge-dialogs';

// Mismos topes que apps/backend/src/gtm/knowledge.ts (MAX_KNOWLEDGE_EVENTS/
// MAX_KNOWLEDGE_PARAMETERS) — repetidos acá solo para deshabilitar los
// botones de "Agregar" con un mensaje ANTES de que el request falle; el
// backend sigue siendo la fuente real de verdad, esto es puramente
// informativo. Topes EXACTOS al seed por defecto (55/32, ver
// gtm/knowledge-seed.ts) — apenas se crea la organización ya están llenos a
// propósito; agregar algo nuevo requiere borrar antes un evento/parámetro
// 'custom' (los únicos borrables).
const MAX_EVENTS = 55;
const MAX_PARAMETERS = 32;

const EVENT_TYPE_FILTERS: Array<{ value: 'all' | KnowledgeEventProtectionLevel; label: string }> = [
  { value: 'all', label: 'Todos' },
  { value: 'custom', label: EVENT_PROTECTION_LABEL.custom },
  { value: 'standard', label: EVENT_PROTECTION_LABEL.standard },
  { value: 'ecommerce', label: EVENT_PROTECTION_LABEL.ecommerce },
];

/** Fila de la lista de Knowledge: todas las filas viven dentro de UNA tarjeta con divisores (antes, una tarjeta suelta por fila). */
const KNOWLEDGE_ROW_CLASS =
  'flex cursor-pointer items-start gap-3 px-4 py-3 transition-colors hover:bg-muted/50';

/** Buscador con ícono, mismo patrón de `div.relative` + `pl-9` que ya usa `members-panel.tsx` para el ícono a la izquierda de un `Input` (no hay ningún componente `ui/` con esto incorporado). */
function SearchInput({
  value,
  onChange,
  'aria-label': ariaLabel,
}: {
  value: string;
  onChange: (value: string) => void;
  'aria-label': string;
}) {
  return (
    // Ancho fijo, no flex-1 (pedido explícito, se veía "muy ancho"). Mismo
    // lenguaje visual que los chips de tipo (`rounded-full border-border
    // bg-card`, ver EventTypeFilterChips) en vez de la caja `rounded-md` por
    // defecto del `Input` — pedido explícito, para que ambos controles del
    // header se vean como un mismo conjunto. Sin placeholder (pedido
    // explícito) — el ícono de lupa ya lo explica, `aria-label` cubre accesibilidad.
    <div className="relative w-full sm:w-56">
      <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
      <Input
        value={value}
        onChange={(event) => onChange(event.target.value)}
        aria-label={ariaLabel}
        className="h-8 rounded-full border-border bg-card pl-8 text-xs font-semibold focus-visible:ring-1"
      />
    </div>
  );
}

/** Píldoras Todos/Personalizado/Estándar/Ecommerce con conteo — mismo patrón visual que `pending-filter-chips.tsx`/`approval-filter-chips.tsx`. Exclusivo de Eventos: los parámetros no se clasifican. */
function EventTypeFilterChips({
  events,
  value,
  onChange,
}: {
  events: KnowledgeEventEntry[];
  value: 'all' | KnowledgeEventProtectionLevel;
  onChange: (filter: 'all' | KnowledgeEventProtectionLevel) => void;
}) {
  const counts: Record<'all' | KnowledgeEventProtectionLevel, number> = {
    all: events.length,
    custom: events.filter((e) => e.protectionLevel === 'custom').length,
    standard: events.filter((e) => e.protectionLevel === 'standard').length,
    ecommerce: events.filter((e) => e.protectionLevel === 'ecommerce').length,
  };

  return (
    <div className="flex flex-wrap items-center gap-2">
      {EVENT_TYPE_FILTERS.map(({ value: filterValue, label }) => (
        <button
          key={filterValue}
          type="button"
          onClick={() => onChange(filterValue)}
          className={cn(
            'flex h-8 items-center gap-2 rounded-full border px-3 text-xs font-semibold transition-colors',
            value === filterValue
              ? 'border-primary bg-primary text-primary-foreground'
              : 'border-border bg-card text-muted-foreground hover:border-foreground/30 hover:text-foreground'
          )}
        >
          {label}
          <Badge className={value === filterValue ? 'bg-primary-foreground/20 text-primary-foreground' : undefined}>
            {counts[filterValue]}
          </Badge>
        </button>
      ))}
    </div>
  );
}

/**
 * "Knowledge" (pedido explícito, ver ARCHITECTURE.md 12.6) — vocabulario
 * GLOBAL de la organización, editable exclusivamente acá (nunca una tool
 * del chat). Dos listas de nivel superior, Eventos y Parámetros (pedido
 * explícito: crear/editar/borrar un parámetro vive en su propia lista, no
 * dentro del popup de un evento — ahí solo se ELIGE de lo ya creado, nunca
 * se crea, para no obligar a crear-y-seleccionar en la misma interacción).
 * Cualquiera con sesión ve las listas; agregar/editar/borrar exige ser
 * owner/admin de la organización (mismo gate que
 * tag-placement-policy-card.tsx), reflejando el gate real del backend
 * (`requireOrgAdmin`).
 */
export function KnowledgePanel() {
  return (
    <Suspense fallback={null}>
      <KnowledgePanelInner />
    </Suspense>
  );
}

function KnowledgePanelInner() {
  // Web y escritorio: en escritorio no hay sesión de Better Auth.
  const isOrgAdmin = useIsOrgAdmin();
  const { data: knowledge, isLoading, isError, error, refetch } = useKnowledge();

  const createEvent = useCreateKnowledgeEvent();
  const updateEvent = useUpdateKnowledgeEvent();
  const deleteEvent = useDeleteKnowledgeEvent();
  const deleteParameter = useDeleteKnowledgeParameter();

  const [editingEvent, setEditingEvent] = useState<KnowledgeEventEntry | 'new' | null>(null);
  const [pendingDeleteEvent, setPendingDeleteEvent] = useState<KnowledgeEventEntry | null>(null);
  const [editingParameter, setEditingParameter] = useState<KnowledgeParameterEntry | 'new' | null>(null);
  const [pendingDeleteParameter, setPendingDeleteParameter] = useState<KnowledgeParameterEntry | null>(null);
  const [eventSearch, setEventSearch] = useState('');
  const [eventTypeFilter, setEventTypeFilter] = useState<'all' | KnowledgeEventProtectionLevel>('all');
  const [parameterSearch, setParameterSearch] = useState('');
  // Un solo FAB "Agregar" para las 2 tabs (pedido explícito) — abre el
  // diálogo de evento o de parámetro según cuál tab está activa.
  const [activeTab, setActiveTab] = useState<'events' | 'parameters'>('events');

  if (isLoading) {
    return <PageSkeleton width="narrow" />;
  }
  if (isError) {
    return (
      <PageContainer width="narrow">
        <PageHeader title="Knowledge" />
        <ErrorState
          message={error instanceof Error ? error.message : 'No se pudo cargar Knowledge.'}
          onRetry={() => refetch()}
        />
      </PageContainer>
    );
  }

  const events = knowledge?.events ?? [];
  const parameters = knowledge?.parameters ?? [];
  const atMaxEvents = events.length >= MAX_EVENTS;
  const atMaxParameters = parameters.length >= MAX_PARAMETERS;

  const filteredEvents = events.filter(
    (event) =>
      (eventTypeFilter === 'all' || event.protectionLevel === eventTypeFilter) &&
      event.name.toLowerCase().includes(eventSearch.trim().toLowerCase())
  );
  const filteredParameters = parameters.filter((parameter) =>
    parameter.name.toLowerCase().includes(parameterSearch.trim().toLowerCase())
  );

  // Nunca usar directamente el snapshot guardado en `editingEvent`/`editingParameter`
  // para los datos del dialog — bug real: al tildar/destildar un parámetro,
  // la mutación invalida la query y `events`/`parameters` traen el estado
  // nuevo, pero el snapshot local (seteado una sola vez al abrir) seguía
  // apuntando al objeto viejo. Se busca por id en la lista ya refrescada en
  // cada render; el snapshot solo sirve de resguardo para el instante entre
  // crear algo y que el refetch todavía no llegó.
  const liveEditingEvent =
    editingEvent && editingEvent !== 'new'
      ? (events.find((e) => e.id === editingEvent.id) ?? editingEvent)
      : editingEvent;
  const liveEditingParameter =
    editingParameter && editingParameter !== 'new'
      ? (parameters.find((p) => p.id === editingParameter.id) ?? editingParameter)
      : editingParameter;

  // Clickear la fila abre el mismo diálogo para cualquiera (antes solo el
  // lápiz lo abría, y ni existía para un evento 'ecommerce' o un parámetro
  // protegido — bloqueado no significa invisible, siempre tiene que poder
  // VERSE). Entra en modo edición real solo si es admin Y el evento no es
  // 'ecommerce' / el parámetro no está protegido para ecommerce — el resto
  // (no-admin, o protegido aunque seas admin) es de solo lectura completa.
  const isEventReadOnly =
    liveEditingEvent !== null && liveEditingEvent !== 'new' && (!isOrgAdmin || liveEditingEvent.protectionLevel === 'ecommerce');
  const isParameterReadOnly =
    liveEditingParameter !== null &&
    liveEditingParameter !== 'new' &&
    (!isOrgAdmin || liveEditingParameter.protectedForEcommerce);

  function handleConfirmDeleteEvent() {
    if (!pendingDeleteEvent) return;
    deleteEvent.mutate(pendingDeleteEvent.id, {
      onSuccess: () => toast.success(`Se eliminó el evento "${pendingDeleteEvent.name}".`),
      onError: (err) => toast.error(err instanceof Error ? err.message : 'No se pudo eliminar el evento.'),
    });
    setPendingDeleteEvent(null);
  }

  function handleConfirmDeleteParameter() {
    if (!pendingDeleteParameter) return;
    deleteParameter.mutate(pendingDeleteParameter.id, {
      onSuccess: () => toast.success(`Se eliminó el parámetro "${pendingDeleteParameter.name}".`),
      onError: (err) => toast.error(err instanceof Error ? err.message : 'No se pudo eliminar el parámetro.'),
    });
    setPendingDeleteParameter(null);
  }

  return (
    <PageContainer width="narrow">
      <PageHeader
        title="Knowledge"
        description="Vocabulario de eventos y parámetros de la organización que el chat usa como base para saber qué crear y cómo en cada propiedad."
      />

      <Tabs
        value={activeTab}
        onValueChange={(value) => setActiveTab(value as 'events' | 'parameters')}
        className="flex flex-col gap-4"
      >
        {/* Antes Eventos y Parámetros eran dos listas apiladas en la misma
            página (había que bajar para ver Parámetros) — ahora son tabs,
            mismo componente `ui/tabs.tsx` que ya usa `settings-panel.tsx`,
            nunca una tab bar nueva. El conteo va en el propio trigger, no
            repetido como título de sección. Buscador + filtro comparten la
            misma fila que los triggers (pedido explícito) y cambian según
            la tab activa — el botón Agregar es el FAB flotante de más abajo,
            compartido entre las dos tabs. */}
        <div className="flex flex-wrap items-center gap-2">
          {/* Estilo subrayado (referencia del usuario), no el tab pill por
              defecto de ui/tabs.tsx — mismo criterio que settings-panel.tsx,
              que también pisa el estilo default con su propio className. */}
          <TabsList className="gap-5 rounded-none bg-transparent p-0">
            <TabsTrigger
              value="events"
              className="gap-1.5 rounded-none border-b-2 border-transparent px-0.5 py-1.5 text-sm font-medium text-muted-foreground data-[state=active]:bg-transparent data-[state=active]:border-foreground data-[state=active]:text-foreground data-[state=active]:font-semibold data-[state=active]:shadow-none"
            >
              Eventos
              <Badge>
                {events.length}/{MAX_EVENTS}
              </Badge>
            </TabsTrigger>
            <TabsTrigger
              value="parameters"
              className="gap-1.5 rounded-none border-b-2 border-transparent px-0.5 py-1.5 text-sm font-medium text-muted-foreground data-[state=active]:bg-transparent data-[state=active]:border-foreground data-[state=active]:text-foreground data-[state=active]:font-semibold data-[state=active]:shadow-none"
            >
              Parámetros
              <Badge>
                {parameters.length}/{MAX_PARAMETERS}
              </Badge>
            </TabsTrigger>
          </TabsList>

          {activeTab === 'events'
            ? events.length > 0 && (
                <div className="flex flex-1 flex-wrap items-center justify-end gap-2">
                  <SearchInput value={eventSearch} onChange={setEventSearch} aria-label="Buscar evento por nombre" />
                  <EventTypeFilterChips events={events} value={eventTypeFilter} onChange={setEventTypeFilter} />
                </div>
              )
            : parameters.length > 0 && (
                <div className="flex flex-1 justify-end">
                  <SearchInput
                    value={parameterSearch}
                    onChange={setParameterSearch}
                    aria-label="Buscar parámetro por nombre"
                  />
                </div>
              )}
        </div>

        {/* `data-[state=inactive]:hidden` explícito: Tailwind emite `.flex{display:flex}`
            en la capa de utilidades, que en la cascada pisa el `[hidden]{display:none}`
            de la capa base (preflight) — sin esto, el contenido de la tab inactiva
            queda oculto solo a la vista pero sigue ocupando alto (gap-4 del padre
            cuenta 2 hijos en vez de 1), que es justo el espacio de más reportado al
            cambiar de tab. */}
        <TabsContent value="events" className="mt-0 flex flex-col gap-2.5 data-[state=inactive]:hidden">
          {events.length === 0 ? (
            <EmptyState icon={Zap} message="Todavía no hay ningún evento cargado." />
          ) : filteredEvents.length === 0 ? (
            <EmptyState variant="inline" icon={SearchX} message="Ningún evento coincide con la búsqueda o el filtro." />
          ) : (
            <Card className="divide-y divide-border overflow-hidden">
              {filteredEvents.map((event) => (
              // La fila no es un control: contiene sus propios botones (Editar, Eliminar)
              // y un botón dentro de otro no se puede usar con teclado ni lector de
              // pantalla. Abrir el detalle es el botón del nombre; el clic en el resto
              // de la fila es solo un atajo de mouse (las acciones frenan la propagación).
              <div
                key={event.id}
                data-testid="knowledge-row"
                className={KNOWLEDGE_ROW_CLASS}
                onClick={() => setEditingEvent(event)}
              >
                <div className="min-w-0 flex-1">
                  <button
                    type="button"
                    onClick={(clickEvent) => {
                      clickEvent.stopPropagation();
                      setEditingEvent(event);
                    }}
                    className="rounded-sm text-left text-sm font-medium text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    {event.name}
                  </button>
                  <p className="text-sm text-muted-foreground">{event.description}</p>
                </div>
                {isOrgAdmin &&
                  (event.protectionLevel === 'ecommerce' ? (
                    <div className="flex shrink-0 items-center p-2" title="No se puede editar ni eliminar porque es un evento estándar de ecommerce.">
                      <Lock className="h-3.5 w-3.5 text-muted-foreground" aria-label="No se puede editar ni eliminar porque es un evento estándar de ecommerce." />
                    </div>
                  ) : (
                    <div className="flex shrink-0 items-center gap-1">
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        aria-label={`Editar ${event.name}`}
                        onClick={(clickEvent) => {
                          clickEvent.stopPropagation();
                          setEditingEvent(event);
                        }}
                      >
                        <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                      </Button>
                      {event.protectionLevel === 'custom' && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          aria-label={`Eliminar ${event.name}`}
                          onClick={(clickEvent) => {
                            clickEvent.stopPropagation();
                            setPendingDeleteEvent(event);
                          }}
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        </Button>
                      )}
                    </div>
                  ))}
              </div>
            ))}
            </Card>
          )}
        </TabsContent>

        <TabsContent value="parameters" className="mt-0 flex flex-col gap-2.5 data-[state=inactive]:hidden">
          {parameters.length === 0 ? (
            <EmptyState icon={Variable} message="Todavía no hay ningún parámetro cargado." />
          ) : filteredParameters.length === 0 ? (
            <EmptyState variant="inline" icon={SearchX} message="Ningún parámetro coincide con la búsqueda." />
          ) : (
            <Card className="divide-y divide-border overflow-hidden">
              {filteredParameters.map((parameter) => (
              // La fila no es un control: contiene sus propios botones (Editar, Eliminar)
              // y un botón dentro de otro no se puede usar con teclado ni lector de
              // pantalla. Abrir el detalle es el botón del nombre; el clic en el resto
              // de la fila es solo un atajo de mouse (las acciones frenan la propagación).
              <div
                key={parameter.id}
                data-testid="knowledge-row"
                className={KNOWLEDGE_ROW_CLASS}
                onClick={() => setEditingParameter(parameter)}
              >
                <div className="min-w-0 flex-1">
                  <button
                    type="button"
                    onClick={(clickEvent) => {
                      clickEvent.stopPropagation();
                      setEditingParameter(parameter);
                    }}
                    className="rounded-sm text-left text-sm font-medium text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    {parameter.name}
                  </button>
                  <p className="text-sm text-muted-foreground">{parameter.description}</p>
                </div>
                {isOrgAdmin &&
                  (parameter.protectedForEcommerce ? (
                    <div className="flex shrink-0 items-center p-2" title="No se puede editar ni eliminar porque es obligatorio para un evento estándar de ecommerce.">
                      <Lock className="h-3.5 w-3.5 text-muted-foreground" aria-label="No se puede editar ni eliminar porque es obligatorio para un evento estándar de ecommerce." />
                    </div>
                  ) : (
                    <div className="flex shrink-0 items-center gap-1">
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        aria-label={`Editar ${parameter.name}`}
                        onClick={(clickEvent) => {
                          clickEvent.stopPropagation();
                          setEditingParameter(parameter);
                        }}
                      >
                        <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        aria-label={`Eliminar ${parameter.name}`}
                        onClick={(clickEvent) => {
                          clickEvent.stopPropagation();
                          setPendingDeleteParameter(parameter);
                        }}
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      </Button>
                    </div>
                  ))}
              </div>
              ))}
            </Card>
          )}
        </TabsContent>
      </Tabs>

      {/* FAB único (pedido explícito) — circular, sin texto, el símbolo + ya lo explica. Mismo patrón de posición/sombra que pending-execute-fab.tsx. */}
      {isOrgAdmin && (
        <Button
          type="button"
          size="icon"
          onClick={() => (activeTab === 'events' ? setEditingEvent('new') : setEditingParameter('new'))}
          disabled={activeTab === 'events' ? atMaxEvents : atMaxParameters}
          title={
            activeTab === 'events'
              ? atMaxEvents
                ? `Llegaste al máximo de ${MAX_EVENTS} eventos`
                : 'Agregar evento'
              : atMaxParameters
                ? `Llegaste al máximo de ${MAX_PARAMETERS} parámetros`
                : 'Agregar parámetro'
          }
          aria-label={activeTab === 'events' ? 'Agregar evento' : 'Agregar parámetro'}
          className="fixed bottom-9 right-16 h-14 w-14 rounded-full shadow-lg sm:right-20"
        >
          <Plus className="h-5 w-5" aria-hidden="true" />
        </Button>
      )}

      <EventDialog
        open={editingEvent !== null}
        onOpenChange={(open) => !open && setEditingEvent(null)}
        editingEvent={liveEditingEvent === 'new' ? null : liveEditingEvent}
        allEvents={events}
        allParameters={parameters}
        readOnly={isEventReadOnly}
        onSubmit={(form) => {
          if (editingEvent && editingEvent !== 'new') {
            updateEvent.mutate(
              { id: editingEvent.id, ...form },
              {
                onSuccess: () => toast.success(`Se actualizó el evento "${form.name}".`),
                onError: (err) => toast.error(err instanceof Error ? err.message : 'No se pudo editar el evento.'),
              }
            );
          } else {
            createEvent.mutate(form, {
              // No cierra el dialog — pasa a modo edición del evento recién
              // creado, para poder tildar de una los parámetros que ya
              // existen en la lista de Parámetros, sin tener que reabrirlo
              // a mano.
              onSuccess: (created) => {
                toast.success(`Se agregó el evento "${form.name}".`);
                setEditingEvent({ ...created, parameters: [] });
              },
              onError: (err) => toast.error(err instanceof Error ? err.message : 'No se pudo agregar el evento.'),
            });
          }
        }}
        isPending={createEvent.isPending || updateEvent.isPending}
      />

      <AlertDialog open={pendingDeleteEvent !== null} onOpenChange={(open) => !open && setPendingDeleteEvent(null)}>
        <AlertDialogContent>
          <AlertDialogHeader icon={AlertTriangle}>
            <AlertDialogTitle>¿Eliminar "{pendingDeleteEvent?.name}"?</AlertDialogTitle>
            <AlertDialogDescription>
              El chat deja de usar este evento como referencia de inmediato. No afecta nada ya publicado en GTM.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancelar</AlertDialogCancel>
            <AlertDialogAction onClick={handleConfirmDeleteEvent}>Eliminar</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <ParameterDialog
        open={editingParameter !== null}
        onOpenChange={(open) => !open && setEditingParameter(null)}
        editingParameter={editingParameter === 'new' ? null : editingParameter}
        existingEntries={parameters}
        onSaved={() => setEditingParameter(null)}
        readOnly={isParameterReadOnly}
      />

      <AlertDialog
        open={pendingDeleteParameter !== null}
        onOpenChange={(open) => !open && setPendingDeleteParameter(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader icon={AlertTriangle}>
            <AlertDialogTitle>¿Eliminar "{pendingDeleteParameter?.name}"?</AlertDialogTitle>
            <AlertDialogDescription>
              Deja de estar disponible en todos los eventos que lo usan.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancelar</AlertDialogCancel>
            <AlertDialogAction onClick={handleConfirmDeleteParameter}>Eliminar</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </PageContainer>
  );
}

