'use client';

import { Suspense, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { useIsOrgAdmin } from '../hooks/use-is-org-admin';
import { useProperties } from '../hooks/use-properties';
import {
  useTagPlacementPolicy,
  useSetTagPlacementPolicy,
  type TagPlacementMode,
  type TagPlacementPair,
} from '../hooks/use-tag-placement-policy';
import { Button } from './ui/button';
import { Label } from './ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './ui/select';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from './ui/tooltip';
import { SettingsSection } from './settings-section';
import { TagSplitPolicyDialog } from './tag-split-policy-dialog';
import { Info } from 'lucide-react';
import { hubSdkSaveWarning } from '../lib/tracking-sdk-hub-copy';

/** Aviso (nunca bloqueo) si algún receptor elegido ya tiene el SDK publicado. */
function warnIfHubHasSdk(aliases: string[] | undefined) {
  if (aliases && aliases.length > 0) toast.warning(hubSdkSaveWarning(aliases));
}

/**
 * Política de en qué propiedad crear cada TIPO de tag — para orgs que
 * separan contenedores por límite de espacio de GTM (ver ARCHITECTURE.md
 * 12.5): uno solo para Custom HTML, otro solo para plantillas/triggers que
 * escuchan el evento. Solo tiene sentido declararla cuando hay 2+ propiedades
 * CONECTADAS a la organización (pedido explícito — vale lo conectado, no la
 * selección de trabajo efímera de `?properties=`): con una sola conectada se
 * muestra en "Propiedades independientes" y el intento de separar avisa con
 * toast; con ninguna no hay nada que decidir y no se renderiza nada.
 * `useProperties()` no depende de la URL: la fuente de verdad es la lista de
 * propiedades conectadas a la org, no la selección efímera de `?properties=`.
 */
export function TagPlacementPolicyCard() {
  return (
    <Suspense fallback={null}>
      <TagPlacementPolicyCardInner />
    </Suspense>
  );
}

function TagPlacementPolicyCardInner() {
  const { data: properties } = useProperties();
  const isOrgAdmin = useIsOrgAdmin();
  const { data: policy, isError: isPolicyError } = useTagPlacementPolicy();
  const setPolicy = useSetTagPlacementPolicy();

  const [mode, setMode] = useState<TagPlacementMode>('independent');
  const [pairs, setPairs] = useState<TagPlacementPair[]>([]);
  // Sin esto, un refetch de fondo (ej. volver el foco a la pestaña) puede
  // pisar en silencio lo que el admin ya venía eligiendo a mitad de edición
  // — bug real encontrado en auditoría. Una vez que toca cualquier control,
  // se deja de sincronizar con el servidor hasta guardar (o hasta que el
  // efecto vea una policy nueva tras el guardado exitoso).
  const [dirty, setDirty] = useState(false);
  const [splitDialogOpen, setSplitDialogOpen] = useState(false);
  // Modo y state de edición previos a abrir el diagrama de separación: si se
  // cancela sin aplicar asignación se vuelve atrás completo, sin dejar un
  // "split" sin propiedades ni un Guardar fantasma por un dirty a medias.
  const prevModeRef = useRef<TagPlacementMode>('independent');
  const prevDirtyRef = useRef(dirty);
  const prevPairsRef = useRef<TagPlacementPair[]>([]);
  // Vale la cantidad de propiedades CONECTADAS (pedido explícito): el split
  // depende de la org, no de la selección transitoria de `?properties=`.
  const canSplit = (properties ?? []).length >= 2;

  // Al cambiar de organización la política se descarta (`resetScopedData`): lo
  // que se venía editando era de la anterior y no debe guardarse en la nueva.
  useEffect(() => {
    if (!policy) setDirty(false);
  }, [policy]);

  useEffect(() => {
    if (!policy || dirty) return;
    // Con menos de 2 propiedades conectadas la separación no tiene sentido: el
    // modo se muestra por default como 'independent' aunque el servidor diga
    // otra cosa y el intento de cambiarlo se bloquea con toast (ver abajo).
    setMode(canSplit ? policy.mode : 'independent');
    setPairs(canSplit ? policy.pairs : []);
  }, [policy, dirty, canSplit]);

  if (!properties || properties.length < 1) return null;

  function handleSave() {
    if (mode === 'split_by_type' && pairs.length === 0) {
      toast.error('Conecta al menos una propiedad Custom HTML con una plantilla.');
      return;
    }
    const seen = new Set<string>();
    for (const [index, pair] of pairs.entries()) {
      const invalid =
        !pair.customHtmlProperty ||
        !pair.listenerProperty ||
        pair.customHtmlProperty === pair.listenerProperty;
      if (invalid) {
        toast.error(`Elige una propiedad distinta para cada tipo de tag en el par ${index + 1}.`);
        return;
      }
      for (const alias of [pair.customHtmlProperty, pair.listenerProperty]) {
        if (seen.has(alias)) {
          toast.error('Una propiedad no puede repetirse entre pares.');
          return;
        }
        seen.add(alias);
      }
    }
    setPolicy.mutate(mode === 'split_by_type' ? { mode, pairs } : { mode }, {
      onSuccess: (saved) => {
        toast.success('Configuración guardada');
        warnIfHubHasSdk(saved.sdkOnHubAliases);
        setDirty(false);
      },
      onError: (error) => toast.error(error instanceof Error ? error.message : 'No se pudo guardar.'),
    });
  }

  // "Aplicar" del popup guarda directo, sin depender del botón "Guardar" de
  // la tarjeta detrás (pedido explícito — antes quedaba solo en memoria y un
  // segundo click en "Guardar" era fácil de pasar por alto). Si falla, el
  // popup se queda abierto para reintentar en vez de perder la conexión armada.
  function handleSplitApply(assignments: TagPlacementPair[]) {
    setPolicy.mutate(
      { mode: 'split_by_type', pairs: assignments },
      {
        onSuccess: (saved) => {
          setMode('split_by_type');
          setPairs(assignments);
          setDirty(false);
          setSplitDialogOpen(false);
          toast.success('Configuración guardada');
          warnIfHubHasSdk(saved.sdkOnHubAliases);
        },
        onError: (error) => toast.error(error instanceof Error ? error.message : 'No se pudo guardar.'),
      }
    );
  }

  function openSplitEditor() {
    // Guarda el estado previo a editar: si se cancela el diagrama se vuelve
    // atrás completo (misma mecánica que elegir el modo en el select). Cambia
    // mode a split al abrir: el select es controlado, si no se setea acá el
    // card seguiría en 'independent' y al Guardar se mandaría ese modo — bug
    // real encontrado al probar el demo (los pares se perdían "sin guardarse").
    prevModeRef.current = mode;
    prevDirtyRef.current = dirty;
    prevPairsRef.current = pairs;
    setMode('split_by_type');
    setDirty(true);
    setSplitDialogOpen(true);
  }

  const disabled = !isOrgAdmin;

  return (
    <SettingsSection
      title="Propiedades"
      description="Si separas los tags en dos propiedades por el límite de GTM, indícalo una vez y el chat pondrá cada tag en la que corresponde."
    >
      <TooltipProvider>
        <div className="flex flex-col gap-3">
          {isPolicyError && (
          <p className="text-xs text-destructive">
            No se pudo cargar la política actual. Lo que guardes aquí puede pisar un valor que no llegaste a ver.
          </p>
        )}

        <div className="flex w-full flex-col gap-1">
          <Label>Modo</Label>
          <Select
            value={mode}
            onValueChange={(value) => {
              if (value === 'split_by_type') {
                if (!canSplit) {
                  toast.error('La separación por tipo de tag requiere dos propiedades.');
                  return;
                }
                openSplitEditor();
              } else {
                setMode(value as TagPlacementMode);
                setDirty(true);
              }
            }}
            disabled={disabled}
          >
            <SelectTrigger className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="independent">
                <span className="flex items-center gap-1.5">
                  Propiedades independientes
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <span
                        tabIndex={-1}
                        aria-hidden="true"
                        className="flex cursor-help items-center text-muted-foreground"
                      >
                        <Info className="h-3.5 w-3.5" />
                      </span>
                    </TooltipTrigger>
                    <TooltipContent>
                      Cada propiedad se gestiona por separado: el chat crea cada tag en la propiedad activa, sin
                      repartirlos por tipo.
                    </TooltipContent>
                  </Tooltip>
                </span>
              </SelectItem>
              <SelectItem value="split_by_type">
                <span className="flex items-center gap-1.5">
                  Separación por tipo de tag
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <span
                        tabIndex={-1}
                        aria-hidden="true"
                        className="flex cursor-help items-center text-muted-foreground"
                      >
                        <Info className="h-3.5 w-3.5" />
                      </span>
                    </TooltipTrigger>
                    <TooltipContent>
                      El chat separa por tipo: los tags de Custom HTML en una propiedad y los de
                      plantillas/triggers en otra, según los pares que declares en la política.
                    </TooltipContent>
                  </Tooltip>
                </span>
              </SelectItem>
            </SelectContent>
          </Select>
        </div>

        {isOrgAdmin && dirty && (
          <Button size="sm" onClick={handleSave} disabled={setPolicy.isPending} className="self-start">
            Guardar
          </Button>
        )}
        {isOrgAdmin && mode === 'split_by_type' && pairs.length > 0 && !dirty && (
          <Button size="sm" variant="outline" onClick={openSplitEditor} className="self-start">
            Editar
          </Button>
        )}
        {!isOrgAdmin && (
          <p className="text-xs text-muted-foreground">
            Necesitas ser propietario o administrador de la organización para cambiar esto.
          </p>
        )}
        </div>
      </TooltipProvider>

      <TagSplitPolicyDialog
        open={splitDialogOpen}
        onOpenChange={(open) => {
          if (!open) {
            // Cancelar sin aplicar: se vuelve al modo y al estado de edición
            // previos, sin dejar un "split" sin asignación a medio camino.
            setMode(prevModeRef.current);
            setDirty(prevDirtyRef.current);
            setPairs(prevPairsRef.current);
          }
          setSplitDialogOpen(open);
        }}
        properties={properties ?? []}
        initialState={pairs}
        onApply={handleSplitApply}
        isSaving={setPolicy.isPending}
      />
    </SettingsSection>
  );
}