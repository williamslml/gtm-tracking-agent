'use client';

/**
 * Campo "Plataforma" del formulario guiado del primer mensaje: elige entre
 * las conexiones ya configuradas en el detalle de la propiedad (más "Otros").
 */
import { useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { usePlatformStatus } from '../hooks/use-platform-status';
import { connectionLabel, destinationLabelFor, type DestinationConnection } from '../lib/destination-platforms';
import { cn } from '../lib/utils';
import { Button } from './ui/button';
import { Checkbox } from './ui/checkbox';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from './ui/dialog';
import { DIALOG_LIST_SCROLL_CLASS, FieldLabel, PICKER_TRIGGER_CLASS } from './chat-first-message-fields';

/** Encabezado de la tabla de destinos: mismo tratamiento que el de la tabla
 *  del popup de Plataformas (mayúsculas, tracking amplio, muted). */
const CHAT_TH_CLASS =
  'px-4 py-2.5 text-left text-xs font-semibold uppercase tracking-wide text-muted-foreground';

/** Estados que cuentan como "activado" — misma regla (y mismo criterio) que la
 *  tabla del popup de Plataformas: la base existe y está publicada en GTM. */
const CONNECTED_STATES = new Set(['installed']);

export function DestinationsField({
  propertyAlias,
  connections,
  selectedConnectionIds,
  onToggleConnection,
  otherSelected,
  onToggleOther,
}: {
  propertyAlias: string | null;
  connections: DestinationConnection[];
  selectedConnectionIds: string[];
  onToggleConnection: (connectionId: string) => void;
  otherSelected: boolean;
  onToggleOther: () => void;
}) {
  const [open, setOpen] = useState(false);
  // El estado real en GTM (endpoint caro) se pide SOLO mientras el diálogo de
  // destinos está abierto — no al renderizar el chat. Comparte caché con el
  // popup de Plataformas (misma clave, `staleTime: Infinity`).
  const { data: statusData } = usePlatformStatus(open ? propertyAlias : null);
  const destinationCount = selectedConnectionIds.length + (otherSelected ? 1 : 0);

  /** `unknown` = todavía no sabemos el estado real (el endpoint está en
   *  camino): el punto se pinta neutro, nunca rojo, para no decir
   *  "desactivado" sin dato. */
  function connectionStatusState(platform: string): 'connected' | 'disconnected' | 'unknown' {
    if (!statusData) return 'unknown';
    const status = (statusData.platforms ?? []).find((item) => item.platform === platform);
    return status && CONNECTED_STATES.has(status.state) ? 'connected' : 'disconnected';
  }

  return (
    <div className="flex flex-col gap-2">
      <FieldLabel number={7} htmlFor="first-message-destinations">
        Plataforma
      </FieldLabel>
      <p className="text-xs text-muted-foreground">
        Elige a dónde enviarle los datos de este evento. Las plataformas se configuran en el detalle de la
        propiedad.
      </p>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogTrigger asChild>
          <button type="button" id="first-message-destinations" className={PICKER_TRIGGER_CLASS}>
            <span className={destinationCount === 0 ? 'text-muted-foreground' : undefined}>
              {destinationCount === 0
                ? 'Elige a dónde enviar'
                : `${destinationCount} destino${destinationCount === 1 ? '' : 's'} seleccionado${destinationCount === 1 ? '' : 's'}`}
            </span>
            <ChevronDown className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
          </button>
        </DialogTrigger>
        <DialogContent aria-describedby={undefined}>
          <DialogHeader>
            <DialogTitle>Elige a dónde enviar</DialogTitle>
          </DialogHeader>
          <div className={`max-h-72 ${DIALOG_LIST_SCROLL_CLASS}`}>
            {/* Misma tabla que el popup de Plataformas (pedido explícito del
                usuario): Plataforma / Alias / ID. El check de selección va
                en la PRIMERA columna a propósito: con alias o IDs largos la
                tabla se ensanchaba y la última columna quedaba cortada por
                el `overflow-hidden`, así que el check dejaba de verse. */}
            <div className="overflow-hidden rounded-lg border border-border">
              <table className="w-full border-collapse text-sm">
                <thead>
                  <tr className="border-b border-divider">
                    <th scope="col" className={cn(CHAT_TH_CLASS, 'w-10')}>
                      <span className="sr-only">Enviar</span>
                    </th>
                    <th scope="col" className={CHAT_TH_CLASS}>
                      Plataforma
                    </th>
                    <th scope="col" className={CHAT_TH_CLASS}>
                      Alias
                    </th>
                    <th scope="col" className={CHAT_TH_CLASS}>
                      ID
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {connections.map((connection) => {
                    const statusState = connectionStatusState(connection.platform);
                    return (
                      <tr key={connection.id} className="border-b border-border">
                        <td className="px-4 py-3">
                          <Checkbox
                            checked={selectedConnectionIds.includes(connection.id)}
                            onCheckedChange={() => onToggleConnection(connection.id)}
                            aria-label={`Enviar a ${connectionLabel(connection)}`}
                          />
                        </td>
                        <td className="px-4 py-3">
                          <span className="flex min-w-0 items-center gap-2 font-medium text-foreground">
                            <span
                              className={cn(
                                'h-1.5 w-1.5 shrink-0 rounded-full',
                                statusState === 'unknown'
                                  ? 'animate-pulse bg-muted-foreground'
                                  : statusState === 'connected'
                                    ? 'bg-success'
                                    : 'bg-destructive'
                              )}
                              aria-hidden="true"
                            />
                            <span className="truncate">{destinationLabelFor(connection.platform)}</span>
                          </span>
                        </td>
                        <td className="break-words px-4 py-3 text-muted-foreground">{connection.alias?.trim() || '—'}</td>
                        <td className="break-all px-4 py-3 font-mono text-xs text-muted-foreground">
                          {connection.platformId?.trim() || '—'}
                        </td>
                      </tr>
                    );
                  })}
                  <tr className="border-b-0">
                    <td className="px-4 py-3">
                      <Checkbox checked={otherSelected} onCheckedChange={onToggleOther} aria-label="Enviar a Otros" />
                    </td>
                    <td className="px-4 py-3 font-medium text-foreground">Otros</td>
                    <td className="break-words px-4 py-3 text-muted-foreground">Otra plataforma</td>
                    <td className="px-4 py-3 font-mono text-xs text-muted-foreground">—</td>
                  </tr>
                </tbody>
              </table>
            </div>
            {connections.length === 0 && (
              <p className="px-1 pt-2 text-xs text-muted-foreground">Todavía no tienes plataformas conectadas.</p>
            )}
          </div>
          <Button type="button" className="mt-2 w-full" onClick={() => setOpen(false)}>
            Listo
          </Button>
        </DialogContent>
      </Dialog>
    </div>
  );
}
