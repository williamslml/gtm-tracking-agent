'use client';

import { useState } from 'react';
import { toast } from 'sonner';
import { useProperties } from '../hooks/use-properties';
import { usePendingItems } from '../hooks/use-pending-items';
import { useCreateEventContract } from '../hooks/use-event-contracts';
import { Button } from './ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger, DialogDescription } from './ui/dialog';
import { Input } from './ui/input';
import { Label } from './ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './ui/select';
import { Textarea } from './ui/textarea';

export const MECHANISM_LABEL = {
  dataLayer: 'dataLayer.push()',
  postMessage: 'postMessage',
  server_side: 'server-side',
} as const;

/**
 * Confirmación humana real de un contrato de evento cruzado (ver
 * ARCHITECTURE.md 12.2) — el modelo solo lo propone como texto en el chat,
 * esto es lo que efectivamente lo registra (POST /api/event-contracts,
 * src/gtm/event-contracts-routes.ts). `workspaceId` de cada propiedad se
 * omite a propósito (no `useActiveWorkspace`, que vive en `?workspace=` de
 * la URL y chocaría entre las dos propiedades del formulario) — el backend
 * ya resuelve al workspace activo de cada una sin necesidad de mandarlo.
 */
export function EventContractDialog({ defaultProperty }: { defaultProperty: string }) {
  const [open, setOpen] = useState(false);
  const [emitterProperty, setEmitterProperty] = useState(defaultProperty);
  const [receiverProperty, setReceiverProperty] = useState('');
  const [emitterItemId, setEmitterItemId] = useState('');
  const [receiverItemId, setReceiverItemId] = useState('');
  const [eventName, setEventName] = useState('');
  const [mechanism, setMechanism] = useState<'dataLayer' | 'postMessage' | 'server_side'>('dataLayer');
  const [parametersJson, setParametersJson] = useState('{}');

  const { data: properties } = useProperties();
  const { data: emitterItems } = usePendingItems(emitterProperty || null, null);
  const { data: receiverItems } = usePendingItems(receiverProperty || null, null);
  const createContract = useCreateEventContract();

  function reset() {
    setEmitterProperty(defaultProperty);
    setReceiverProperty('');
    setEmitterItemId('');
    setReceiverItemId('');
    setEventName('');
    setMechanism('dataLayer');
    setParametersJson('{}');
  }

  function handleSubmit() {
    if (!eventName.trim() || !emitterItemId || !receiverItemId || !receiverProperty) return;

    let parsed: unknown;
    try {
      parsed = JSON.parse(parametersJson);
    } catch {
      toast.error('Los parámetros tienen que ser un JSON válido, por ejemplo {"monto": "number"}.');
      return;
    }
    // JSON.parse acepta primitivos válidos como "42" o "null" sin tirar
    // excepción — bug real encontrado en auditoría: sin este chequeo, el
    // front nunca detectaba que no era un objeto y el error terminaba
    // llegando recién desde el backend (Zod), poco legible en el toast.
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      toast.error('Los parámetros tienen que ser un objeto JSON, por ejemplo {"monto": "number"}.');
      return;
    }
    const parametersSchema = parsed as Record<string, unknown>;

    createContract.mutate(
      {
        eventName: eventName.trim(),
        emitterProperty,
        emitterItemId,
        receiverProperty,
        receiverItemId,
        parametersSchema,
        mechanism,
      },
      {
        onSuccess: () => {
          toast.success('Se confirmó el contrato de evento.');
          setOpen(false);
          reset();
        },
        onError: (error) => toast.error(error instanceof Error ? error.message : 'No se pudo confirmar el contrato.'),
      }
    );
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        // Cerrar con X/Escape a mitad de carga dejaba los datos viejos: al
        // reabrir se veían la propiedad/items/JSON del intento anterior, que
        // pueden no corresponder a la propiedad activa actual.
        if (!next) reset();
        setOpen(next);
      }}
    >
      <DialogTrigger asChild>
        <Button variant="outline" size="sm">
          Declarar contrato de evento
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Confirmar contrato de evento cruzado</DialogTitle>
          <DialogDescription>Registra el evento que una propiedad envía y la otra recibe.</DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-3">
          <div className="grid grid-cols-2 gap-3">
            <div className="flex flex-col gap-1">
              <Label>Propiedad emisora</Label>
              <Select
                value={emitterProperty}
                onValueChange={(value) => {
                  setEmitterProperty(value);
                  setEmitterItemId('');
                }}
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {properties?.map((p) => (
                    <SelectItem key={p.alias} value={p.alias}>
                      {p.alias}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="flex flex-col gap-1">
              <Label>Propiedad receptora</Label>
              <Select
                value={receiverProperty}
                onValueChange={(value) => {
                  setReceiverProperty(value);
                  setReceiverItemId('');
                }}
              >
                <SelectTrigger>
                  <SelectValue placeholder="Elige una propiedad" />
                </SelectTrigger>
                <SelectContent>
                  {properties
                    ?.filter((p) => p.alias !== emitterProperty)
                    .map((p) => (
                      <SelectItem key={p.alias} value={p.alias}>
                        {p.alias}
                      </SelectItem>
                    ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="flex flex-col gap-1">
              <Label>Item emisor</Label>
              <Select value={emitterItemId} onValueChange={setEmitterItemId} disabled={!emitterProperty}>
                <SelectTrigger>
                  <SelectValue placeholder="Elige un tag" />
                </SelectTrigger>
                <SelectContent>
                  {emitterItems?.map((item) => (
                    <SelectItem key={item.id} value={item.id}>
                      {item.entityName}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="flex flex-col gap-1">
              <Label>Item receptor</Label>
              <Select value={receiverItemId} onValueChange={setReceiverItemId} disabled={!receiverProperty}>
                <SelectTrigger>
                  <SelectValue placeholder="Elige un tag" />
                </SelectTrigger>
                <SelectContent>
                  {receiverItems?.map((item) => (
                    <SelectItem key={item.id} value={item.id}>
                      {item.entityName}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="flex flex-col gap-1">
            <Label htmlFor="event-contract-name">Nombre del evento</Label>
            <Input
              id="event-contract-name"
              value={eventName}
              onChange={(e) => setEventName(e.target.value)}
              placeholder="Ej: recarga_click"
            />
          </div>

          <div className="flex flex-col gap-1">
            <Label>Mecanismo</Label>
            <Select value={mechanism} onValueChange={(value) => setMechanism(value as typeof mechanism)}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {(Object.keys(MECHANISM_LABEL) as Array<keyof typeof MECHANISM_LABEL>).map((key) => (
                  <SelectItem key={key} value={key}>
                    {MECHANISM_LABEL[key]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="flex flex-col gap-1">
            <Label htmlFor="event-contract-params">Parámetros (JSON)</Label>
            <Textarea
              id="event-contract-params"
              value={parametersJson}
              onChange={(e) => setParametersJson(e.target.value)}
              placeholder='{"monto": "number", "metodo_pago": "string"}'
              className="font-mono text-xs"
            />
          </div>

          <Button
            onClick={handleSubmit}
            disabled={createContract.isPending || !eventName.trim() || !emitterItemId || !receiverItemId}
          >
            Confirmar contrato
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
