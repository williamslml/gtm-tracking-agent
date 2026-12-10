'use client';

import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import type { SpaceReference } from '../lib/space-client';
import { applySdkUpdate, getSdkUpdateStatus, sdkErrorMessage, type SdkUpdateStatus } from '../lib/sdk-update';
import { Badge } from './ui/badge';
import { Button } from './ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from './ui/dialog';

type Ready = Extract<SdkUpdateStatus, { ok: true }>;

/** Por qué no se puede actualizar ahora, en el idioma de la persona. */
function blockedText(status: Ready): string | null {
  if (status.canUpdate || status.state !== 'update_available') return null;
  if (status.reason === 'owner_must_update') {
    const who = status.owner?.displayName || status.owner?.email;
    return who ? `Solo la persona propietaria puede actualizar el SDK. Pídeselo a ${who}.` : 'Solo la persona propietaria puede actualizar el SDK.';
  }
  if (status.reason === 'space_not_current') return 'Actualiza primero el servicio del espacio.';
  if (status.reason === 'app_update_required') return sdkErrorMessage('app_update_required');
  return null;
}

/**
 * «Versión del SDK» del espacio activo: qué versión sirve su Worker, si hay una nueva (firmada) y, solo para la
 * persona propietaria, «Actualizar SDK» con las notas a la vista antes de confirmar. Es opcional: sin hacer nada el
 * espacio sigue sirviendo el SDK que trae la aplicación.
 */
export function SdkVersionPanel({ uid, space }: { uid: string; space: SpaceReference }) {
  const queryClient = useQueryClient();
  const queryKey = ['sdk-update', uid, space.key];
  const query = useQuery({
    queryKey,
    queryFn: () => getSdkUpdateStatus(space),
    retry: false,
    staleTime: 60_000,
    refetchOnWindowFocus: false,
  });
  const [confirming, setConfirming] = useState(false);
  const [updating, setUpdating] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  const status = query.data;
  const ready = status && status.ok ? status : null;

  async function update(version: string) {
    setUpdating(true);
    setFailure(null);
    try {
      const result = await applySdkUpdate(space, version);
      if (!result.ok) {
        setFailure(sdkErrorMessage(result.error));
        if (result.error === 'release_changed') await queryClient.invalidateQueries({ queryKey });
        return;
      }
      if (!result.verified) {
        setFailure(sdkErrorMessage('sdk_not_served'));
        return;
      }
      setConfirming(false);
      toast.success(`SDK ${result.sdkVersion} instalado.`);
      await queryClient.invalidateQueries({ queryKey });
    } catch {
      setFailure(sdkErrorMessage(''));
    } finally {
      setUpdating(false);
    }
  }

  return (
    <div className="space-y-2 rounded-lg border border-border bg-card p-3" data-testid="sdk-version-panel">
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs font-semibold text-foreground">Versión del SDK</p>
        {ready?.state === 'up_to_date' && <Badge variant="default" className="px-1.5 py-0 text-[0.55rem]">Al día</Badge>}
        {ready?.state === 'update_available' && <Badge variant="default" className="px-1.5 py-0 text-[0.55rem]">Nueva versión</Badge>}
      </div>
      {query.isPending ? (
        <p className="text-xs text-muted-foreground">Consultando…</p>
      ) : !ready ? (
        <div className="space-y-2">
          <p className="text-xs text-muted-foreground">{sdkErrorMessage(status && !status.ok ? status.error : 'unknown')}</p>
          <Button type="button" size="sm" variant="outline" onClick={() => void query.refetch()}>Reintentar</Button>
        </div>
      ) : (
        <>
          <p className="text-xs text-muted-foreground">
            {ready.installedVersion ? `Instalada en este espacio: ${ready.installedVersion}.` : `Este espacio sirve el SDK de la aplicación (${ready.bundledVersion}).`}
          </p>
          {ready.state === 'error' && (
            <div className="space-y-2">
              <p className="text-xs text-muted-foreground">{sdkErrorMessage(ready.error ?? '')}</p>
              <Button type="button" size="sm" variant="outline" onClick={() => void query.refetch()}>Reintentar</Button>
            </div>
          )}
          {ready.state === 'update_available' && ready.release && (
            <>
              <p className="text-xs text-foreground">Hay una versión nueva: {ready.release.version}.</p>
              {blockedText(ready) && <p className="text-xs text-muted-foreground">{blockedText(ready)}</p>}
              {ready.canUpdate && <Button type="button" size="sm" onClick={() => { setFailure(null); setConfirming(true); }}>Actualizar SDK</Button>}
            </>
          )}
          <p className="text-[0.65rem] text-muted-foreground">
            Los sitios cargan el SDK desde el Worker de este espacio. Si el sitio tiene una política de contenido (CSP), debe permitir esa dirección en
            «script-src».
          </p>
        </>
      )}
      <Dialog open={confirming} onOpenChange={(next) => { if (!updating) setConfirming(next); }}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Actualizar SDK a la versión {ready?.release?.version}</DialogTitle>
            <DialogDescription>Se publicará en el Worker de «{space.name}», en tu cuenta de Cloudflare. Los sitios la usarán cuando recarguen.</DialogDescription>
          </DialogHeader>
          <ul className="list-disc space-y-1 pl-4 text-xs text-foreground">
            {ready?.release?.notes.map((note) => <li key={note}>{note}</li>)}
          </ul>
          {failure && <p role="alert" className="text-xs text-destructive">{failure}</p>}
          <Button type="button" disabled={updating || !ready?.release} onClick={() => ready?.release && void update(ready.release.version)}>
            {updating ? 'Actualizando…' : failure ? 'Reintentar' : 'Actualizar SDK'}
          </Button>
        </DialogContent>
      </Dialog>
    </div>
  );
}
