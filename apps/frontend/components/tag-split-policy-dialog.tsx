'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { cn } from '../lib/utils';
import type { GtmProperty } from '../lib/types';
import type { TagPlacementPair } from '../hooks/use-tag-placement-policy';
import { Button } from './ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from './ui/dialog';
import { Cable } from 'lucide-react';

type Side = 'left' | 'right';

interface CableDrag {
  sourceSide: Side;
  sourceId: string;
  x: number;
  y: number;
}

// Un color distinto por cable (pedido explícito): con más de un par se puede
// distinguir qué Custom HTML alimenta qué Plantilla — paleta de tokens del
// tema (ver globals.css), ciclada por índice.
const CABLE_STROKE_COLORS = [
  'stroke-success',
  'stroke-info',
  'stroke-warning',
  'stroke-destructive',
  'stroke-primary',
] as const;

/** devuelve (null, alias) → un par por cable, chips movibles entre zonas — ver ui-plantilla.htm. */
export function TagSplitPolicyDialog({
  open,
  onOpenChange,
  properties,
  initialState,
  onApply,
  isSaving = false,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  properties: GtmProperty[];
  initialState: TagPlacementPair[];
  onApply: (pairs: TagPlacementPair[]) => void;
  isSaving?: boolean;
}) {
  const workspaceRef = useRef<HTMLDivElement>(null);
  const leftColRef = useRef<HTMLDivElement>(null);
  const rightColRef = useRef<HTMLDivElement>(null);
  const draggingChipRef = useRef<string | null>(null);
  const cableDragRef = useRef<CableDrag | null>(null);
  // Alias ya colocados en alguna columna esta vez que el diálogo está abierto.
  // La inicialización mete TODOS los activos de una; cuando llega un alias
  // nuevo a mitad de edición (ej. se conectó otro contenedor) los efectos de
  // abajo lo reparten para equilibrar columnas SIN tocar los cables ya hechos.
  const placedAliasesRef = useRef<Set<string>>(new Set());

  const aliases = useMemo(() => properties.map((p) => p.alias), [properties]);

  const [leftCards, setLeftCards] = useState<string[]>([]);
  const [rightCards, setRightCards] = useState<string[]>([]);
  const [connections, setConnections] = useState<Record<string, string>>({});
  const [draggingChip, setDraggingChip] = useState<string | null>(null);
  const [dragOverColumn, setDragOverColumn] = useState<Side | null>(null);
  const [cableDrag, setCableDrag] = useState<CableDrag | null>(null);
  const [validTargetId, setValidTargetId] = useState<string | null>(null);
  // Fuerza a recalcular los trazos una vez asentado el layout: al abrir, la
  // animación de Radix está en curso y getBoundingClientRect() devuelve
  // posiciones a medio camino (bug real: el cable "no se ve" al entrar y
  // recién aparece tras un refocus que provoca otro render). Solo el setter
  // importa — el valor en sí no se lee en ningún lado, cada bump ya fuerza el
  // re-render que hace falta para que `drawCable` vuelva a medir el DOM real.
  const [, setLayoutTick] = useState(0);

  // Al abrir se reparten las propiedades automáticamente: las que ya forman
  // par van a su zona (Custom HTML / Plantillas) y el resto se divide por la
  // mitad entre las dos columnas (con 2 propiedades, 1 a cada lado) — el
  // usuario mueve desde ahí con drag & drop.
  useEffect(() => {
    if (!open) return;
    const known = new Set(aliases);
    const conns: Record<string, string> = {};
    for (const pair of initialState) {
      if (known.has(pair.customHtmlProperty) && known.has(pair.listenerProperty)) {
        conns[pair.customHtmlProperty] = pair.listenerProperty;
      }
    }
    const htmls = new Set(Object.keys(conns));
    const listeners = new Set(Object.values(conns));
    const rest = aliases.filter((a) => !htmls.has(a) && !listeners.has(a));
    const mid = Math.ceil(rest.length / 2);
    setLeftCards([...htmls, ...rest.slice(0, mid)]);
    setRightCards([...listeners, ...rest.slice(mid)]);
    setConnections(conns);
    setCableDrag(null);
    setValidTargetId(null);
    setDraggingChip(null);
    setDragOverColumn(null);
    placedAliasesRef.current = new Set(aliases);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // Propiedades que llegan con el diálogo abierto: se colocan alternadas
  // (pareja → columnas distintas) para equilibrar, sin tocar los cables ya
  // dibujados — el usuario sigue moviendo desde ahí.
  useEffect(() => {
    if (!open) return;
    const placed = placedAliasesRef.current;
    const newcomers = aliases.filter((a) => !placed.has(a));
    if (newcomers.length === 0) return;
    const mid = Math.ceil(newcomers.length / 2);
    setLeftCards((prev) => [...prev, ...newcomers.slice(0, mid)]);
    setRightCards((prev) => [...prev, ...newcomers.slice(mid)]);
    for (const a of newcomers) placed.add(a);
  }, [open, aliases]);

  function workspaceRect() {
    return workspaceRef.current?.getBoundingClientRect() ?? { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
  }

  function centerOf(el: Element | null) {
    if (!el) return { x: 0, y: 0 };
    const rect = el.getBoundingClientRect();
    const svgRect = workspaceRect();
    return { x: rect.left + rect.width / 2 - svgRect.left, y: rect.top + rect.height / 2 - svgRect.top };
  }

  function nodeDotOf(side: Side, alias: string) {
    const root = workspaceRef.current;
    if (!root) return null;
    return (
      Array.from(root.querySelectorAll<HTMLElement>('[data-chip]')).find(
        (el) => el.dataset.chip === alias && el.dataset.side === side
      )?.querySelector('.node-dot') ?? null
    );
  }

  const cables = useMemo(
    () =>
      leftCards.flatMap((leftId) =>
        rightCards.includes(connections[leftId] ?? '')
          ? [{ leftId, rightId: connections[leftId] as string }]
          : []
      ),
    [leftCards, rightCards, connections]
  );
  const connectedRight = useMemo(() => new Set(Object.values(connections)), [connections]);
  const applyReady = cables.length > 0;

  // Recalcular los trazos tras el paint (doble rAF) y al redimensionar: sin
  // esto el cable queda dibujado con las coordenadas de la animación de
  // apertura, no de la posición final de los chips.
  useEffect(() => {
    if (!open) return;
    let secondRaf = 0;
    const firstRaf = requestAnimationFrame(() => {
      secondRaf = requestAnimationFrame(() => setLayoutTick((t) => t + 1));
    });
    return () => {
      cancelAnimationFrame(firstRaf);
      cancelAnimationFrame(secondRaf);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    // Bug real: un listener anónimo distinto en cada llamada hace que
    // `removeEventListener` nunca matchee al que agregó `addEventListener`
    // (compara por referencia de función) — cada apertura del diálogo dejaba
    // un listener de resize acumulado sin limpiar nunca. Con la función
    // nombrada, cleanup y registro apuntan a la misma referencia.
    function handleResize() {
      setLayoutTick((t) => t + 1);
    }
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, [open]);

  function drawCable(leftId: string, rightId: string) {
    const s = centerOf(nodeDotOf('left', leftId));
    const e = centerOf(nodeDotOf('right', rightId));
    const dx = Math.abs(e.x - s.x) * 0.5;
    return `M ${s.x} ${s.y} C ${s.x + dx} ${s.y}, ${e.x - dx} ${e.y}, ${e.x} ${e.y}`;
  }

  function removeConnectionsFor(id: string) {
    setConnections((prev) => {
      const next: Record<string, string> = {};
      for (const [k, v] of Object.entries(prev)) {
        if (k === id || v === id) continue;
        next[k] = v;
      }
      return next;
    });
  }

  function handleDotPointerDown(event: React.PointerEvent<HTMLElement>, side: Side, alias: string) {
    event.preventDefault();
    event.stopPropagation();
    const dot = event.currentTarget;
    try {
      dot.setPointerCapture(event.pointerId);
    } catch {
      // jsdom no implementa pointer capture — el drag sigue andando con los listeners de window
    }
    removeConnectionsFor(alias);
    const c = centerOf(dot);
    setCableDrag({ sourceSide: side, sourceId: alias, x: c.x, y: c.y });
    setValidTargetId(null);
  }

  useEffect(() => {
    cableDragRef.current = cableDrag;
  }, [cableDrag]);

  useEffect(() => {
    if (!cableDrag) return;

    function targetChipAt(x: number, y: number): HTMLElement | null {
      const el = document.elementFromPoint(x, y);
      return (el as HTMLElement | null)?.closest?.('[data-chip]') ?? null;
    }

    function handlePointerMove(event: PointerEvent) {
      const svgRect = workspaceRect();
      setCableDrag((d) => (d ? { ...d, x: event.clientX - svgRect.left, y: event.clientY - svgRect.top } : d));
      const source = cableDragRef.current;
      if (!source) return;
      const target = targetChipAt(event.clientX, event.clientY);
      const targetId = target && target.dataset.side !== source.sourceSide ? target.dataset.chip ?? null : null;
      setValidTargetId(targetId);
    }

    function handlePointerUp(event: PointerEvent) {
      const source = cableDragRef.current;
      setCableDrag(null);
      setValidTargetId(null);
      if (!source) return;
      const target = targetChipAt(event.clientX, event.clientY);
      if (!target || target.dataset.side === source.sourceSide) return;
      const leftId = source.sourceSide === 'left' ? source.sourceId : (target.dataset.chip ?? '');
      const rightId = source.sourceSide === 'right' ? source.sourceId : (target.dataset.chip ?? '');
      if (!leftId || !rightId) return;
      setConnections((prev) => {
        const next: Record<string, string> = {};
        for (const [k, v] of Object.entries(prev)) if (v !== rightId) next[k] = v;
        next[leftId] = rightId;
        return next;
      });
    }

    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', handlePointerUp);
    return () => {
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
    };
  }, [cableDrag]);

  function getDragAfterElement(container: HTMLElement, y: number): HTMLElement | null {
    let after: HTMLElement | null = null;
    let offset = Number.NEGATIVE_INFINITY;
    for (const child of Array.from(container.querySelectorAll<HTMLElement>('[data-chip]'))) {
      const box = child.getBoundingClientRect();
      const o = y - box.top - box.height / 2;
      if (o < 0 && o > offset) {
        offset = o;
        after = child;
      }
    }
    return after;
  }

  function handleChipDragStart(event: React.DragEvent<HTMLElement>, alias: string) {
    draggingChipRef.current = alias;
    setDraggingChip(alias);
    // jsdom no construye un DataTransfer real en fireEvent.dragStart — defensivo.
    if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
  }

  function handleChipDragEnd() {
    draggingChipRef.current = null;
    setDraggingChip(null);
    setDragOverColumn(null);
  }

  function handleColumnDragOver(event: React.DragEvent<HTMLDivElement>, side: Side) {
    const id = draggingChipRef.current;
    if (!id) return;

    const targetList = side === 'left' ? leftCards : rightCards;
    const otherList = side === 'left' ? rightCards : leftCards;
    const inTarget = targetList.includes(id);
    const fromOther = otherList.includes(id);
    if (!inTarget && !fromOther) return;

    // Regla fija: siempre mínimo 1 chip por zona. Si el chip es el único de
    // su columna, moverlo a la otra la dejaría vacía — el drop se bloquea
    // (sin preventDefault, el navegador no dispara el drop en esa columna).
    if (fromOther && otherList.length === 1) return;

    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
    setDragOverColumn(side);
    const colEl = side === 'left' ? leftColRef.current : rightColRef.current;
    if (!colEl) return;
    const after = getDragAfterElement(colEl, event.clientY);
    const afterId = after ? after.dataset.chip : null;

    let next = inTarget ? targetList.filter((a) => a !== id) : [...targetList];
    if (afterId && afterId !== id) {
      const idx = next.indexOf(afterId);
      next = idx >= 0 ? [...next.slice(0, idx), id, ...next.slice(idx)] : [...next, id];
    } else {
      next = [...next, id];
    }

    if (side === 'left') {
      setLeftCards(next);
      if (fromOther) {
        setRightCards(otherList.filter((a) => a !== id));
        removeConnectionsFor(id);
      }
    } else {
      setRightCards(next);
      if (fromOther) {
        setLeftCards(otherList.filter((a) => a !== id));
        removeConnectionsFor(id);
      }
    }
  }

  function handleColumnDrop(event: React.DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setDragOverColumn(null);
  }

  function isConnected(side: Side, alias: string) {
    return side === 'left' ? Boolean(connections[alias]) : connectedRight.has(alias);
  }

  function handleApply() {
    const pairs = cables.map((c) => ({ customHtmlProperty: c.leftId, listenerProperty: c.rightId }));
    onApply(pairs);
  }

  function renderChip(side: Side, alias: string) {
    const connected = isConnected(side, alias);
    return (
      <div
        key={`${side}-${alias}`}
        data-chip={alias}
        data-side={side}
        draggable
        onDragStart={(e) => handleChipDragStart(e, alias)}
        onDragEnd={handleChipDragEnd}
        className={cn(
          'relative flex cursor-grab items-center rounded-[10px] border border-border bg-card px-4 py-3 text-sm font-medium text-foreground shadow-sm transition-all',
          'hover:border-muted-foreground/40 hover:shadow-md',
          'active:cursor-grabbing',
          draggingChip === alias && 'scale-[1.02] opacity-40 shadow-lg',
          validTargetId === alias && 'border-success bg-success-subtle'
        )}
      >
        <span aria-hidden="true" className="mr-3 select-none leading-none text-muted-foreground/70">
          ⋮⋮
        </span>
        {alias}
        <span
          role="button"
          aria-label={`Conectar con cable: ${alias}`}
          title="Arrastra este punto hasta un chip de la otra columna para conectarlo"
          onPointerDown={(e) => handleDotPointerDown(e, side, alias)}
          className={cn(
            'node-dot absolute top-1/2 z-30 h-4 w-4 -translate-y-1/2 cursor-crosshair rounded-full border-[3px] border-card ring-1 ring-border transition-all',
            'hover:scale-125',
            side === 'left' ? '-right-2' : '-left-2',
            connected ? 'bg-success ring-1 ring-success' : 'bg-muted-foreground/60'
          )}
        />
      </div>
    );
  }

  return (
    <Dialog open={open} onOpenChange={(next) => !isSaving && onOpenChange(next)}>
      <DialogContent className="max-w-3xl gap-0 overflow-hidden p-0">
        <div className="flex items-center justify-between border-b border-divider px-8 py-5 pr-12">
          <DialogTitle className="flex items-center gap-2">
            <span className="flex h-9 w-9 items-center justify-center rounded-full border border-border bg-muted text-muted-foreground">
              <Cable aria-hidden="true" className="h-5 w-5" />
            </span>
            Conexión de propiedades
          </DialogTitle>
        </div>

        <DialogHeader className="px-8 pt-5">
          <DialogDescription className="sr-only">
            Conecta cada propiedad Custom HTML (hace el push a dataLayer) con su plantilla/trigger (escucha el
            evento y hace el envío) arrastrando el nodo de un chip al nodo de la otra columna.
          </DialogDescription>
        </DialogHeader>

        <div className="px-8">
          <div className="mt-4 grid grid-cols-[1fr_120px_1fr] gap-4 px-2 pb-2">
            <span className="text-[0.7rem] font-semibold uppercase tracking-wide text-muted-foreground">
              Custom HTML
            </span>
            <span />
            <span className="text-right text-[0.7rem] font-semibold uppercase tracking-wide text-muted-foreground">
              Plantillas
            </span>
          </div>

          <div ref={workspaceRef} className="relative mb-5 grid grid-cols-[1fr_120px_1fr] gap-4">
            <svg
              className="pointer-events-none absolute inset-0 z-10 h-full w-full"
              aria-hidden="true"
            >
              {cables.map((c, index) => (
                <path
                  key={`${c.leftId}-${c.rightId}`}
                  data-cable={`${c.leftId}-${c.rightId}`}
                  d={drawCable(c.leftId, c.rightId)}
                  className={CABLE_STROKE_COLORS[index % CABLE_STROKE_COLORS.length]}
                  strokeWidth={3}
                  fill="none"
                  strokeLinecap="round"
                />
              ))}
              {cableDrag && (
                <path
                  d={(() => {
                    const start = centerOf(nodeDotOf(cableDrag.sourceSide, cableDrag.sourceId));
                    const dx = Math.abs(cableDrag.x - start.x) * 0.5;
                    return `M ${start.x} ${start.y} C ${start.x + dx} ${start.y}, ${cableDrag.x - dx} ${cableDrag.y}, ${cableDrag.x} ${cableDrag.y}`;
                  })()}
                  className="stroke-primary"
                  strokeWidth={3}
                  strokeDasharray="6 6"
                  fill="none"
                />
              )}
            </svg>

            <div
              ref={leftColRef}
              data-column="left"
              onDragOver={(e) => handleColumnDragOver(e, 'left')}
              onDragLeave={() => setDragOverColumn((prev) => (prev === 'left' ? null : prev))}
              onDrop={handleColumnDrop}
              className={cn(
                'relative z-20 flex flex-col gap-3 rounded-[14px] border-2 border-dashed border-transparent p-1 transition-colors',
                dragOverColumn === 'left' && 'border-border bg-border/10'
              )}
            >
              {leftCards.map((alias) => renderChip('left', alias))}
            </div>

            <div className="relative z-20" aria-hidden="true" />

            <div
              ref={rightColRef}
              data-column="right"
              onDragOver={(e) => handleColumnDragOver(e, 'right')}
              onDragLeave={() => setDragOverColumn((prev) => (prev === 'right' ? null : prev))}
              onDrop={handleColumnDrop}
              className={cn(
                'relative z-20 flex flex-col gap-3 rounded-[14px] border-2 border-dashed border-transparent p-1 transition-colors',
                dragOverColumn === 'right' && 'border-border bg-border/10'
              )}
            >
              {rightCards.map((alias) => renderChip('right', alias))}
            </div>
          </div>
        </div>

        <div className="flex items-center justify-between gap-4 border-t border-border bg-background px-8 py-5">
          <p className="max-w-[60%] text-sm text-muted-foreground">
            Las propiedades asignadas nunca pueden repetirse entre zonas.
          </p>
          <Button type="button" onClick={handleApply} disabled={!applyReady || isSaving}>
            {isSaving ? 'Guardando…' : 'Guardar'}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}