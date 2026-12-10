'use client';

/**
 * Cada cuánto se valida en vivo una propiedad (o un evento puntual, con la
 * opción «Igual que la propiedad»). Solo mientras la app está abierta; si
 * estuvo cerrada, al volver se valida una sola vez lo vencido.
 */
import { toast } from 'sonner';
import { useEventFrequency, usePropertyValidationSettings, useUpdatePropertyValidationSettings } from '../hooks/use-catalog-validation';
import { FREQUENCY_OPTIONS_HOURS, frequencyLabel } from '../lib/event-status';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './ui/select';
import { Skeleton } from './ui/skeleton';

const INHERIT = '__property__';

export function PropertyValidationFrequency({ propertyAlias, canEdit }: { propertyAlias: string; canEdit: boolean }) {
  const settings = usePropertyValidationSettings(propertyAlias);
  const update = useUpdatePropertyValidationSettings(propertyAlias);

  if (settings.isLoading) return <Skeleton className="h-9 w-full" />;
  if (settings.isError) {
    return (
      <p className="text-sm text-muted-foreground">
        No se pudo cargar la frecuencia.{' '}
        <button type="button" className="font-medium text-primary underline-offset-4 hover:underline" onClick={() => settings.refetch()}>
          Reintentar
        </button>
      </p>
    );
  }

  return (
    <div className="flex flex-col gap-1.5">
      <Select
        value={String(settings.data?.frequencyHours ?? 24)}
        disabled={!canEdit || update.isPending}
        onValueChange={(value) =>
          update.mutate(Number(value), {
            onSuccess: () => toast.success('Se guardó la frecuencia de validación.'),
            onError: (error) => toast.error(error instanceof Error ? error.message : 'No se pudo guardar la frecuencia.'),
          })
        }
      >
        <SelectTrigger aria-label={`Frecuencia de validación de ${propertyAlias}`}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {FREQUENCY_OPTIONS_HOURS.map((hours) => (
            <SelectItem key={hours} value={String(hours)}>
              {frequencyLabel(hours)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <p className="text-xs text-muted-foreground">
        {canEdit
          ? 'Se valida mientras la app está abierta. Si estuvo cerrada, al volver se valida una sola vez cada evento pendiente.'
          : 'Solo un editor de la propiedad puede cambiar la frecuencia.'}
      </p>
    </div>
  );
}

export function EventValidationFrequency({
  propertyAlias,
  eventId,
  override,
  canEdit,
}: {
  propertyAlias: string;
  eventId: string;
  override: number | null;
  canEdit: boolean;
}) {
  const update = useEventFrequency(propertyAlias);
  return (
    <Select
      value={override === null ? INHERIT : String(override)}
      disabled={!canEdit || update.isPending}
      onValueChange={(value) =>
        update.mutate(
          { id: eventId, frequencyHours: value === INHERIT ? null : Number(value) },
          { onError: (error) => toast.error(error instanceof Error ? error.message : 'No se pudo guardar la frecuencia.') }
        )
      }
    >
      <SelectTrigger aria-label="Frecuencia de validación de este evento" className="h-8">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={INHERIT}>Igual que la propiedad</SelectItem>
        {FREQUENCY_OPTIONS_HOURS.map((hours) => (
          <SelectItem key={hours} value={String(hours)}>
            {frequencyLabel(hours)}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
