'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ArrowRight, Sparkles } from 'lucide-react';
import { useKnowledge } from '../hooks/use-knowledge';
import type { GtmProperty } from '../lib/types';
import {
  DESCRIPTION_CHIPS,
  composeFirstMessage,
  isValidPageUrl,
  type DescriptionChip,
} from '../lib/chat-first-message';
import {
  clearFirstMessageDraft,
  isEmptyFirstMessageDraft,
  loadFirstMessageDraft,
  saveFirstMessageDraft,
} from '../lib/chat-first-message-draft';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { Textarea } from './ui/textarea';
import { composeDestinationsLine, type DestinationConnection } from '../lib/destination-platforms';
import { usePlatformConsents } from '../hooks/use-platform-consents';
import {
  EventPickerField,
  FieldLabel,
  InteractionPickerField,
  PAGE_PROTOCOL,
  PageUrlsField,
  ParametersPickerField,
} from './chat-first-message-fields';
import { DestinationsField } from './chat-first-message-destinations';
import { ErrorState } from './error-state';

const NAME_PLACEHOLDER = '[nombre]';

const chipClassName =
  'rounded-full border border-primary/25 bg-primary/10 px-3 py-1.5 text-xs font-semibold text-primary shadow-sm transition-all hover:-translate-y-0.5 hover:border-primary/50 hover:bg-primary/15 hover:shadow-md';

/**
 * Formulario guiado del primer mensaje del chat (pedido explícito del
 * usuario, sesión de diseño completa: "siempre asumamos que el usuario es
 * burro" — hoja en blanco pura es lo peor para alguien que no sabe cómo
 * pedir un tracking). Reemplaza el `EmptyState` de `chat-panel.tsx` SOLO
 * para el primer mensaje de una conversación nueva; una vez enviado, compone
 * un único mensaje de texto natural y lo manda por el mismo `sendMessage`
 * de siempre — cero cambio de contrato con el backend/modelo.
 *
 * Campos deliberadamente afuera de este formulario (ver lib/chat-first-message.ts):
 * dispositivo, si se repite en varias páginas, tipo de sitio (SPA/normal) —
 * el modelo ya los infiere o los resuelve una tool.
 */
export function ChatFirstMessageForm({
  activeProperty,
  platformAlias,
  onSubmit,
}: {
  activeProperty: GtmProperty | undefined;
  /** Propiedad donde viven las plataformas: con propiedades conectadas, el hub; si no, la activa. */
  platformAlias: string | null;
  onSubmit: (text: string, metadata?: { selectedEventId?: string }) => void;
}) {
  const { data: knowledge, isError: isKnowledgeError, refetch: refetchKnowledge } = useKnowledge();
  const events = knowledge?.events ?? [];
  const allParameters = knowledge?.parameters ?? [];

  // Borrador de sessionStorage (pedido explícito: completar campos sin
  // enviar todavía no debe perderse) — se lee UNA sola vez, al montar, y
  // alimenta el valor inicial de cada campo de abajo vía inicializador
  // perezoso de useState. Nunca se vuelve a leer después del montaje.
  // Destinos: desde acá SOLO se eligen las conexiones ya configuradas (más
  // "Otros") — el alta de plataformas vive en el detalle de la propiedad →
  // Plataformas (pedido explícito del usuario, 2026-09-18). Elegir una
  // conexión acá no crea nada nuevo: el consentimiento ya se registró cuando
  // el usuario la configuró. Es opcional: sin destinos, el pedido sigue siendo
  // el del evento (nada más).
  const [otherSelected, setOtherSelected] = useState(false);

  // Conexiones ya configuradas en Plataformas: se seleccionan por alias y NO
  // se vuelve a pedir el ID. Usa el hook compartido (react-query, caché 24 h)
  // — si ya se consultó antes, se muestra el último valor al instante.
  const { data: consentsData } = usePlatformConsents(platformAlias);
  const connections: DestinationConnection[] = (consentsData?.consents ?? [])
    .filter((consent) => consent.revokedAt === null);
  const [selectedConnectionIds, setSelectedConnectionIds] = useState<string[]>([]);
  // Las conexiones son de una propiedad: al cambiarla, lo elegido deja de aplicar.
  useEffect(() => {
    setSelectedConnectionIds([]);
  }, [platformAlias]);

  function toggleConnection(connectionId: string) {
    setSelectedConnectionIds((prev) =>
      prev.includes(connectionId) ? prev.filter((id) => id !== connectionId) : [...prev, connectionId]
    );
  }

  const [initialDraft] = useState(() => loadFirstMessageDraft());

  const [selectedEventId, setSelectedEventId] = useState<string>(() => initialDraft?.selectedEventId ?? '');
  const selectedEvent = events.find((event) => event.id === selectedEventId);

  const [description, setDescription] = useState(() => initialDraft?.description ?? '');
  const descriptionRef = useRef<HTMLTextAreaElement>(null);

  // Opcional (pedido explícito) — dónde dentro de la página está el
  // elemento, para que browser_find_element pueda desambiguar sin que el
  // usuario tenga que dar un selector técnico.
  const [locationReference, setLocationReference] = useState(() => initialDraft?.locationReference ?? '');

  // Un campo por URL — el elemento puede repetirse en más de una página.
  // Siempre al menos 1 campo (aunque esté vacío o todavía inválido). El
  // protocolo "https://" es fijo y no editable (pedido explícito): cada
  // entrada de `pages` guarda solo lo que va DESPUÉS de ese prefijo.
  const [pages, setPages] = useState<string[]>(() => initialDraft?.pages ?? ['']);
  // Un borrador restaurado con contenido real ya cuenta como "tocado" — si
  // no, el efecto de abajo pisaría lo restaurado con el baseUrl apenas la
  // propiedad activa esté disponible.
  const firstPageTouchedRef = useRef(
    Boolean(initialDraft?.pages.some((page) => page.trim() !== '')) && !initialDraft?.firstPageAuto
  );
  // Precarga el primer campo con el dominio configurado de la propiedad
  // activa (baseUrl) — solo mientras el usuario no lo haya tocado, para no
  // pisar lo que ya escribió si la propiedad activa cambia o tarda en cargar.
  useEffect(() => {
    const baseUrl = activeProperty?.baseUrl;
    if (firstPageTouchedRef.current || !baseUrl) return;
    const withSlash = baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`;
    setPages((prev) => {
      const next = [...prev];
      next[0] = withSlash.replace(/^https?:\/\//i, '');
      return next;
    });
  }, [activeProperty?.baseUrl]);

  function updatePageAt(index: number, value: string) {
    if (index === 0) firstPageTouchedRef.current = true;
    // El prefijo "https://" ya se muestra fijo al lado — si lo tipean o lo
    // pegan (en cualquier posición) se borra solo, nunca queda duplicado.
    const cleaned = value.replace(/https?:\/\//gi, '');
    setPages((prev) => {
      const next = [...prev];
      next[index] = cleaned;
      return next;
    });
  }

  function addPageField() {
    setPages((prev) => [...prev, '']);
  }

  function removePageAt(index: number) {
    setPages((prev) => prev.filter((_, i) => i !== index));
  }

  const fullPageUrls = pages.map((suffix) => `${PAGE_PROTOCOL}${suffix.trim()}`);
  const validPages = fullPageUrls.filter((url) => isValidPageUrl(url));
  const [repeatsAcrossPages, setRepeatsAcrossPages] = useState(() => initialDraft?.repeatsAcrossPages ?? false);

  const [checkedParams, setCheckedParams] = useState<Record<string, boolean>>(() => initialDraft?.checkedParams ?? {});
  // Valor fijo opcional por parámetro (source: 'fixed' en el EventConfig) —
  // para cuando el usuario ya sabe que ese dato nunca cambia (ej. moneda
  // siempre "USD") en vez de que el modelo intente extraerlo del DOM.
  const [fixedValues, setFixedValues] = useState<Record<string, string>>(() => initialDraft?.fixedValues ?? {});
  // El primer render ya arrancó con el valor correcto (del borrador o el
  // default) vía los inicializadores de arriba — sin este guard, este mismo
  // efecto correría también en el montaje y pisaría un checkedParams/
  // fixedValues restaurado con los defaults del evento antes de que el
  // usuario alcance a tocar nada.
  const isFirstParamsResetRef = useRef(true);
  useEffect(() => {
    if (isFirstParamsResetRef.current) {
      isFirstParamsResetRef.current = false;
      return;
    }
    if (!selectedEvent) {
      setCheckedParams({});
      setFixedValues({});
      return;
    }
    const defaults: Record<string, boolean> = {};
    for (const parameter of selectedEvent.parameters) defaults[parameter.id] = !parameter.isOptional;
    setCheckedParams(defaults);
    setFixedValues({});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedEventId]);

  function selectedParameters(): { name: string; fixedValue?: string }[] {
    const source = selectedEvent ? selectedEvent.parameters : allParameters;
    return source
      .filter((parameter) => checkedParams[parameter.id])
      .map((parameter) => ({ name: parameter.name, fixedValue: fixedValues[parameter.id] }));
  }

  const parameterOptions = selectedEvent ? selectedEvent.parameters : allParameters;
  const checkedParameterCount = parameterOptions.filter((parameter) => checkedParams[parameter.id]).length;

  const [interactionType, setInteractionType] = useState(() => initialDraft?.interactionType ?? '');
  // Tipo de elemento del último chip tocado (ver DESCRIPTION_CHIPS): con esto
  // el compositor arma la oración activa sin tener que interpretar la frase
  // libre. Persiste en el borrador.
  const [elementKind, setElementKind] = useState(() => initialDraft?.elementKind ?? '');

  function handleChipClick(chip: DescriptionChip) {
    setDescription(chip.template);
    // Se guarda QUÉ tipo de elemento eligió (no solo el texto de la plantilla):
    // así el mensaje puede armar la oración activa sin parsear la frase libre.
    setElementKind(chip.elementKind);
    requestAnimationFrame(() => {
      const el = descriptionRef.current;
      if (!el) return;
      el.focus();
      const start = chip.template.indexOf(NAME_PLACEHOLDER);
      if (start !== -1) el.setSelectionRange(start, start + NAME_PLACEHOLDER.length);
    });
  }

  // Guarda el borrador en cada cambio de un campo real (nunca de estado de
  // UI transitorio como diálogos abiertos) — si está vacío, borra en vez de
  // dejar un borrador "en blanco" guardado sin necesidad.
  useEffect(() => {
    const draft = {
      selectedEventId,
      description,
      locationReference,
      pages,
      repeatsAcrossPages,
      checkedParams,
      fixedValues,
      interactionType,
      elementKind,
      firstPageAuto: !firstPageTouchedRef.current,
    };
    if (isEmptyFirstMessageDraft(draft)) clearFirstMessageDraft();
    else saveFirstMessageDraft(draft);
  }, [selectedEventId, description, locationReference, pages, repeatsAcrossPages, checkedParams, fixedValues, interactionType, elementKind]);

  // Todos los campos visibles son obligatorios — un campo se oculta solo
  // cuando no hay datos de Knowledge para mostrarlo (Evento/Datos a
  // capturar), y ahí no cuenta como pendiente.
  // Sin el catálogo de eventos los campos Evento y Datos desaparecen: no se
  // envía un pedido incompleto como si no existieran.
  const canSubmit =
    !isKnowledgeError &&
    description.trim().length > 0 &&
    validPages.length > 0 &&
    (events.length === 0 || selectedEventId !== '') &&
    interactionType !== '' &&
    (parameterOptions.length === 0 || checkedParameterCount > 0);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (!canSubmit) return;
    const message = composeFirstMessage({
      description,
      locationReference: locationReference || undefined,
      pages: validPages,
      existingEventName: selectedEvent?.name,
      parameters: selectedParameters(),
      interactionType: interactionType || undefined,
      repeatsAcrossPages,
      elementKind: elementKind || undefined,
    });
    const destinationsLine = composeDestinationsLine(
      connections.filter((connection) => selectedConnectionIds.includes(connection.id)),
      { other: otherSelected }
    );
    onSubmit(destinationsLine ? `${message}\n\n${destinationsLine}` : message, selectedEvent ? { selectedEventId: selectedEvent.id } : undefined);
    // Ya se envió — el borrador de sessionStorage dejaría de tener sentido
    // (una conversación nueva arranca de cero, no con lo que ya se mandó).
    clearFirstMessageDraft();
  }

  return (
    <form
      onSubmit={handleSubmit}
      className="overflow-hidden rounded-2xl border border-primary/15 bg-card shadow-lg shadow-primary/5"
      data-testid="chat-first-message-form"
    >
      <div className="flex items-start gap-3 bg-gradient-to-br from-primary/15 via-primary/5 to-transparent px-6 py-5">
        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-primary to-primary/80 shadow-md shadow-primary/20">
          <Sparkles className="h-5 w-5 text-primary-foreground" aria-hidden="true" />
        </div>
        <div className="flex flex-col gap-0.5">
          <p className="text-base font-semibold text-foreground">Nuevo seguimiento</p>
          <p className="text-sm text-muted-foreground">Cuéntanos qué necesitas medir</p>
        </div>
      </div>

      <div className="flex flex-col gap-4 px-6 py-6">
        {isKnowledgeError && (
          <ErrorState
            message="No se pudieron cargar los eventos y parámetros de la organización. Inténtalo nuevamente para completar el pedido."
            onRetry={() => void refetchKnowledge()}
          />
        )}
        {events.length > 0 && (
          <EventPickerField events={events} selectedEventId={selectedEventId} onChoose={setSelectedEventId} />
        )}

        <div className="flex flex-col gap-2">
          <FieldLabel number={2} htmlFor="first-message-description">
            Trigger
          </FieldLabel>
          <Textarea
            id="first-message-description"
            ref={descriptionRef}
            value={description}
            onChange={(event) => setDescription(event.target.value)}
            placeholder="Ej: el botón Comprar cuando lo clickeo"
            className="min-h-20 resize-none rounded-lg bg-background"
          />
          <div className="flex flex-wrap gap-2">
            {DESCRIPTION_CHIPS.map((chip) => (
              <button key={chip.label} type="button" onClick={() => handleChipClick(chip)} className={chipClassName}>
                {chip.label}
              </button>
            ))}
          </div>
        </div>

        <InteractionPickerField value={interactionType} onChange={setInteractionType} />

        <PageUrlsField
          pages={pages}
          onChangeAt={updatePageAt}
          onAdd={addPageField}
          onRemoveAt={removePageAt}
          repeatsAcrossPages={repeatsAcrossPages}
          onRepeatsAcrossPagesChange={setRepeatsAcrossPages}
        />

        <div className="flex flex-col gap-2">
          <FieldLabel number={5} htmlFor="first-message-location">
            Ubicación o referencia
          </FieldLabel>
          <Input
            id="first-message-location"
            value={locationReference}
            onChange={(event) => setLocationReference(event.target.value)}
            placeholder="Ej: en el hero, en el footer, al lado del menú, o después del título 'Nuestros servicios'"
            className="h-10 rounded-lg bg-background"
          />
        </div>

        <ParametersPickerField
          parameterOptions={parameterOptions}
          hasSelectedEvent={Boolean(selectedEvent)}
          checkedParams={checkedParams}
          setCheckedParams={setCheckedParams}
          fixedValues={fixedValues}
          setFixedValues={setFixedValues}
        />
        <DestinationsField
          propertyAlias={platformAlias}
          connections={connections}
          selectedConnectionIds={selectedConnectionIds}
          onToggleConnection={toggleConnection}
          otherSelected={otherSelected}
          onToggleOther={() => setOtherSelected((prev) => !prev)}
        />
      </div>

      <div className="flex items-center justify-between gap-3 border-t border-border bg-muted/40 px-6 py-4">
        {/* Guía, no salida: el formulario es el primer paso obligatorio de una
            conversación nueva (pedido explícito del usuario, 2026-09-18) — el
            lugar donde antes vivía "Prefiero escribir directamente". */}
        <p className="text-xs font-medium text-muted-foreground">Cuanto más detalle des, mejor será el seguimiento.</p>
        <Button type="submit" disabled={!canSubmit}>
          Enviar
          <ArrowRight className="h-4 w-4" aria-hidden="true" />
        </Button>
      </div>
    </form>
  );
}
