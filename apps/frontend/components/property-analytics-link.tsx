'use client';

/**
 * Vincula una propiedad de GTM Tracking Agent con la propiedad de Analytics que el
 * Monitoreo lee. Es solo lectura: no cambia nada en Analytics ni en Tag Manager.
 */
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { api } from '../lib/api-client';
import { Button } from './ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from './ui/dialog';
import { Label } from './ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './ui/select';
import { errorMessage as message } from '../lib/error-message';

interface Discovery {
  accounts: Array<{ name: string; displayName: string; properties: Array<{ propertyId: string; displayName: string }> }>;
}

function LinkForm({ alias, onDone }: { alias: string; onDone: () => void }) {
  const queryClient = useQueryClient();
  const base = `/properties/${encodeURIComponent(alias)}/ga4`;
  const [chosen, setChosen] = useState('');
  const mapping = useQuery({
    queryKey: ['ga4-mapping', alias],
    queryFn: () => api.get<{ ga4PropertyId: string } | null>(`${base}/mapping`),
  });
  const discovery = useQuery({
    queryKey: ['ga4-discovery', alias],
    queryFn: () => api.get<Discovery>(`${base}/discovery`),
    retry: false,
  });
  const linked = mapping.data?.ga4PropertyId ?? '';
  const options = (discovery.data?.accounts ?? []).flatMap((account) =>
    account.properties.map((property) => ({
      id: property.propertyId,
      label: `${property.displayName} (${account.displayName})`,
    }))
  );

  function finish(text: string) {
    toast.success(text);
    void queryClient.invalidateQueries({ queryKey: ['ga4-mapping', alias] });
    void queryClient.invalidateQueries({ queryKey: ['ga4-overview'] });
    // El vínculo decide de qué propiedad de Analytics salen la salud y las
    // métricas de esta propiedad en Monitoreo: con otro vínculo, lo cacheado es de la anterior.
    for (const root of ['ga4-health', 'ga4-trend', 'ga4-metrics', 'ga4-segments']) {
      void queryClient.invalidateQueries({ queryKey: [root, alias] });
    }
    onDone();
  }

  const save = useMutation({
    mutationFn: () => (linked ? api.put(`${base}/mapping`, { ga4PropertyId: chosen }) : api.post(`${base}/mapping`, { ga4PropertyId: chosen })),
    onSuccess: () => finish('Quedó conectada. Las métricas llegan a Monitoreo en la próxima actualización, dentro de una hora.'),
    onError: (error) => toast.error(message(error, 'No se pudo conectar la propiedad de GA4.')),
  });
  const unlink = useMutation({
    mutationFn: () => api.delete(`${base}/mapping`),
    onSuccess: () => finish('Se desconectó la propiedad de GA4.'),
    onError: (error) => toast.error(message(error, 'No se pudo desconectar la propiedad de GA4.')),
  });

  if (discovery.isPending || mapping.isPending) return <p className="text-sm text-muted-foreground">Cargando…</p>;
  if (discovery.isError || mapping.isError) {
    return (
      <div className="flex flex-col items-start gap-3">
        <p className="text-sm text-muted-foreground">
          {message(discovery.error ?? mapping.error, 'No se pudo leer GA4.')}
        </p>
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={() => {
            void discovery.refetch();
            void mapping.refetch();
          }}
        >
          Reintentar
        </Button>
      </div>
    );
  }
  if (options.length === 0) {
    return <p className="text-sm text-muted-foreground">Tu cuenta de Google no tiene propiedades de GA4 disponibles.</p>;
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-1.5">
        <Label>Propiedad de GA4</Label>
        <Select value={chosen || linked} onValueChange={setChosen}>
          <SelectTrigger aria-label="Propiedad de GA4">
            <SelectValue placeholder="Elige una propiedad" />
          </SelectTrigger>
          <SelectContent>
            {options.map((option) => (
              <SelectItem key={option.id} value={option.id}>
                {option.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <div className="flex items-center justify-between gap-2">
        {linked ? (
          <Button type="button" size="sm" variant="ghost" disabled={unlink.isPending} onClick={() => unlink.mutate()}>
            Desconectar
          </Button>
        ) : (
          <span />
        )}
        <Button type="button" size="sm" disabled={!chosen || chosen === linked || save.isPending} onClick={() => save.mutate()}>
          {save.isPending ? 'Conectando…' : 'Conectar'}
        </Button>
      </div>
    </div>
  );
}

export function PropertyAnalyticsLink({ alias }: { alias: string }) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button type="button" size="sm" variant="outline" aria-label={`GA4 de ${alias}`}>
          GA4
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>GA4 de {alias}</DialogTitle>
          <DialogDescription>Monitoreo lee las métricas de la propiedad de GA4 que elijas. No cambia nada en GA4.</DialogDescription>
        </DialogHeader>
        {open && <LinkForm alias={alias} onDone={() => setOpen(false)} />}
      </DialogContent>
    </Dialog>
  );
}
