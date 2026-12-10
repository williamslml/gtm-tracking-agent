'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { errorMessage } from '../lib/error-message';
import type { SpaceReference } from '../lib/space-client';
import {
  connectExistingSpace, creationStepLabel, deleteIncompleteSpace, detectSpaces, resumeSpace,
  type OwnCompleteSpace, type OwnPartialSpace, type SpaceDetection,
} from '../lib/space-lifecycle';
import { applySpaceUpdate, updateErrorMessage } from '../lib/space-update';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from './ui/alert-dialog';
import { Button } from './ui/button';
import { CloudOff } from 'lucide-react';
import { EmptyState } from './empty-state';
import { ErrorState } from './error-state';
import { ListSkeleton, PageNotice } from './page-layout';

/** Lo que el formulario de creación necesita saber de la detección. */
export type DetectionGate = {
  /** Ya se revisó la cuenta y no hay nada que resolver antes: se puede crear. */
  canCreate: boolean;
  /** La persona eligió crear otro espacio a propósito aunque ya tiene uno completo. */
  allowAnother: boolean;
};

type Phase =
  | { phase: 'loading' }
  | { phase: 'locked' }
  | { phase: 'error'; message: string }
  | { phase: 'done'; data: SpaceDetection };

/**
 * Qué hay ya en la cuenta de Cloudflare elegida, antes de crear un espacio. Cada mensaje
 * trae su acción: entrar, actualizar, retomar o eliminar una creación a medias, o crear
 * uno propio. De otras personas solo se informa que existen.
 */
export function SpaceDetectionPanel({ accountId, displayName, busy, setBusy, ensureUnlocked, onGate, onSpace }: {
  accountId: string;
  displayName?: string;
  busy: boolean;
  setBusy: (value: boolean) => void;
  ensureUnlocked: () => Promise<boolean>;
  onGate: (gate: DetectionGate) => void;
  /** Un espacio quedó disponible en este equipo (entrar, actualizar o retomar). */
  onSpace: (space: SpaceReference) => Promise<void> | void;
}) {
  const [state, setState] = useState<Phase>({ phase: 'loading' });
  const [allowAnother, setAllowAnother] = useState(false);
  const [removing, setRemoving] = useState<OwnPartialSpace | null>(null);
  const requestId = useRef(0);

  const load = useCallback(async () => {
    const id = ++requestId.current;
    setState({ phase: 'loading' });
    setAllowAnother(false);
    try {
      if (!(await ensureUnlocked())) { if (id === requestId.current) setState({ phase: 'locked' }); return; }
      const data = await detectSpaces(accountId);
      if (id === requestId.current) setState({ phase: 'done', data });
    } catch (error) {
      if (id === requestId.current) setState({ phase: 'error', message: errorMessage(error, 'No se pudo revisar tu cuenta de Cloudflare.') });
    }
  }, [accountId, ensureUnlocked]);

  useEffect(() => { void load(); }, [load]);

  const complete = state.phase === 'done' ? state.data.spaces.filter((item): item is OwnCompleteSpace => item.kind === 'own_complete') : [];
  const partial = state.phase === 'done' ? state.data.spaces.filter((item): item is OwnPartialSpace => item.kind === 'own_partial') : [];
  const canCreate = state.phase === 'done' && (complete.length === 0 || allowAnother);
  const another = complete.length > 0 && allowAnother;

  useEffect(() => {
    onGate({ canCreate, allowAnother: another });
  }, [canCreate, another, onGate]);

  async function act(task: () => Promise<void>, failure: string) {
    setBusy(true);
    try { await task(); } catch (error) { toast.error(errorMessage(error, failure)); } finally { setBusy(false); }
  }

  const enter = (item: OwnCompleteSpace) => act(async () => {
    await onSpace(await connectExistingSpace(accountId, item.resourceName));
  }, 'No se pudo iniciar sesión en el espacio.');

  const update = (item: OwnCompleteSpace) => act(async () => {
    const space = await connectExistingSpace(accountId, item.resourceName);
    const result = await applySpaceUpdate(space);
    if (result.ok) toast.success('El espacio se actualizó.');
    else toast.error(updateErrorMessage(result.error));
    await onSpace(space);
  }, 'No se pudo actualizar el espacio.');

  const resume = (item: OwnPartialSpace) => act(async () => {
    await onSpace(await resumeSpace(accountId, item.resourceName, displayName));
  }, 'No se pudo retomar el espacio.');

  const remove = (item: OwnPartialSpace) => act(async () => {
    await deleteIncompleteSpace(accountId, item.resourceName);
    toast.success('Se eliminó el espacio sin terminar.');
    setRemoving(null);
    await load();
  }, 'No se pudo eliminar el espacio.');

  // Mismas primitivas que el resto de las pantallas (page-layout, EmptyState, ErrorState), en tamaño compacto.
  if (state.phase === 'loading') {
    return (
      <div className="flex flex-col gap-2">
        <p role="status" className="text-xs text-muted-foreground">Revisando tu cuenta de Cloudflare…</p>
        <ListSkeleton rows={1} />
      </div>
    );
  }
  if (state.phase === 'locked') {
    return (
      <PageNotice className="px-3 py-2.5 text-xs">
        <span className="flex flex-col gap-2">
          <span>Confirma tu contraseña para revisar si ya tienes espacios en esta cuenta.</span>
          <Button type="button" size="sm" variant="outline" className="self-start" onClick={() => void load()}>Confirmar contraseña</Button>
        </span>
      </PageNotice>
    );
  }
  if (state.phase === 'error') return <ErrorState message={state.message} onRetry={() => void load()} />;

  const { data } = state;
  const nothing = complete.length === 0 && partial.length === 0 && data.foreignComplete === 0;
  return (
    <div className="flex flex-col gap-2 text-xs">
      {nothing && <EmptyState variant="inline" className="py-4" icon={CloudOff} message="Todavía no hay espacios en esta cuenta. Puedes crear el primero." />}

      {complete.map((item) => (
        <div key={item.resourceName} className="flex flex-col gap-2 rounded-lg border border-border bg-card p-2.5">
          <p className="font-medium text-foreground">Ya tienes un espacio en esta cuenta</p>
          <p className="break-words text-muted-foreground">«{item.name}»{item.outdated ? '. Tiene una actualización pendiente.' : '.'}</p>
          <div className="flex flex-wrap gap-2">
            <Button type="button" size="sm" disabled={busy} onClick={() => void enter(item)}>Iniciar sesión</Button>
            {item.outdated && <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void update(item)}>Actualizar</Button>}
          </div>
        </div>
      ))}
      {complete.length > 0 && (another
        ? <p className="text-muted-foreground">Ya tienes un espacio en esta cuenta. Se creará uno adicional.</p>
        : <Button type="button" size="sm" variant="ghost" className="self-start" disabled={busy} onClick={() => setAllowAnother(true)}>Crear otro espacio</Button>)}

      {partial.map((item) => (
        <div key={item.resourceName} className="flex flex-col gap-2 rounded-lg border border-border bg-warning-surface p-2.5 text-warning-surface-foreground">
          <p className="font-medium">Hay un espacio sin terminar</p>
          <p className="break-words">«{item.name}». {creationStepLabel(item.step)}.</p>
          <div className="flex flex-wrap gap-2">
            <Button type="button" size="sm" disabled={busy} onClick={() => void resume(item)}>Retomar</Button>
            <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => setRemoving(item)}>Eliminar y empezar de nuevo</Button>
          </div>
        </div>
      ))}

      {data.foreignComplete > 0 && (
        <PageNotice className="px-3 py-2.5 text-xs">
          {data.foreignComplete === 1 ? 'Esta cuenta de Cloudflare tiene un espacio de otra persona.' : `Esta cuenta de Cloudflare tiene ${data.foreignComplete} espacios de otras personas.`}
          {' '}Para entrar necesitas una invitación. Puedes crear tu propio espacio con «Crear espacio».
        </PageNotice>
      )}
      {!data.directoryAvailable && (
        <div className="flex flex-col gap-1.5 text-muted-foreground">
          <p>No se pudo consultar el directorio de cuentas. Se revisó solo tu cuenta de Cloudflare.</p>
          <Button type="button" size="sm" variant="ghost" className="self-start" disabled={busy} onClick={() => void load()}>Reintentar</Button>
        </div>
      )}

      <AlertDialog open={removing !== null} onOpenChange={(next) => { if (!next && !busy) setRemoving(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>¿Eliminar el espacio sin terminar?</AlertDialogTitle>
            <AlertDialogDescription>
              Se eliminarán de tu cuenta de Cloudflare el servicio y la base de datos «{removing?.resourceName}», creados para «{removing?.name}». Esta acción no se puede deshacer. No se toca nada más de tu cuenta.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>Cancelar</AlertDialogCancel>
            <AlertDialogAction disabled={busy} onClick={(event) => { event.preventDefault(); if (removing) void remove(removing); }}>
              {busy ? 'Eliminando…' : 'Eliminar'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
        </AlertDialog>
    </div>
  );
}
