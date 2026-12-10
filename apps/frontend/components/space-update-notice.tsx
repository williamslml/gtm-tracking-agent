'use client';

import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { toast } from 'sonner';
import { useDesktopIdentity } from '../hooks/use-desktop-identity';
import { useDesktopSpaces } from '../hooks/use-desktop-spaces';
import { APP_NAME } from '../lib/app-name';
import { connectCloudflare, type SpaceReference } from '../lib/space-client';
import {
  applySpaceUpdate, checkSpaceUpdate, needsCloudflareLogin, ownerUpdateMessage, rollbackSpaceUpdate, setSpaceAutoUpdate, updateErrorMessage,
  type SpaceUpdateStatus,
} from '../lib/space-update';
import { Button } from './ui/button';
import { Label } from './ui/label';
import { Switch } from './ui/switch';

/**
 * Aviso del espacio elegido cuando su servicio (Worker y base en Cloudflare) no
 * coincide con esta versión de la app. Se comprueba al abrir el espacio, nunca en
 * segundo plano. Quien organiza ve «Actualizar»; el resto, a quién pedírselo y un
 * mensaje para copiar. Sin nada que avisar no muestra nada.
 */
export function SpaceUpdateNotice() {
  const { account } = useDesktopIdentity();
  const { selected } = useDesktopSpaces();
  if (!account || !selected) return null;
  return <SpaceUpdateBanner key={`${account.id}:${selected.key}`} uid={account.id} space={selected} />;
}

function SpaceUpdateBanner({ uid, space }: { uid: string; space: SpaceReference }) {
  const query = useQuery({
    queryKey: ['space-update', uid, space.key],
    queryFn: () => checkSpaceUpdate(space),
    retry: false,
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const [updating, setUpdating] = useState(false);
  const [failure, setFailure] = useState<{ code: string; detail?: string } | null>(null);
  const [hidden, setHidden] = useState(false);
  // Tras una actualización que no respondió bien: punto de restauración de la base, si se guardó uno.
  const [rollback, setRollback] = useState<{ restoreCommand: string | null } | null>(null);
  const [rollingBack, setRollingBack] = useState(false);
  const autoTried = useRef(false);
  const status = query.data ?? null;

  async function update() {
    setUpdating(true);
    setFailure(null);
    try {
      const result = await applySpaceUpdate(space);
      if (!result.ok) { setFailure({ code: result.error, detail: result.detail }); return; }
      if (result.updated && !result.verified && result.rollbackAvailable) {
        setRollback({ restoreCommand: result.backup?.restoreCommand ?? null });
      } else if (result.updated) {
        toast.success(result.verified ? 'El espacio se actualizó.' : 'El espacio se actualizó. Puede tardar unos minutos en verse en todos los equipos.');
      }
      await query.refetch();
    } catch {
      setFailure({ code: 'update_failed' });
    } finally { setUpdating(false); }
  }

  // Modo automático: un intento al abrir, y nunca después de un fallo sin resolver.
  useEffect(() => {
    if (!status || autoTried.current || !status.auto || !status.canUpdate || status.lastFailure) return;
    autoTried.current = true;
    void update();
  // eslint-disable-next-line react-hooks/exhaustive-deps -- un solo intento por apertura del espacio.
  }, [status]);

  async function goBack() {
    setRollingBack(true);
    setFailure(null);
    try {
      const result = await rollbackSpaceUpdate(space);
      if (!result.ok) { setFailure({ code: result.error, detail: result.detail }); return; }
      setRollback(null);
      toast.success('El espacio volvió a la versión anterior.');
      await query.refetch();
    } catch {
      setFailure({ code: 'rollback_failed' });
    } finally { setRollingBack(false); }
  }

  if (status && (rollback || status.rollbackAvailable) && status.role === 'owner') {
    return (
      <Notice tone="danger">
        <p>El servicio nuevo del espacio «{space.name}» no respondió como se esperaba. Puedes volver a la versión anterior. Tus datos no se tocan.</p>
        {rollback?.restoreCommand && (
          <p>Antes de actualizar se guardó un punto de restauración de la base. Si necesitas restaurarla, copia el comando y ejecútalo en tu equipo.</p>
        )}
        {failure && <FailureText failure={failure} />}
        <Actions>
          <Button size="sm" disabled={rollingBack} onClick={() => void goBack()}>{rollingBack ? 'Volviendo…' : 'Volver a la versión anterior'}</Button>
          {rollback?.restoreCommand && <Button size="sm" variant="outline" onClick={() => void copyRestore(rollback.restoreCommand!)}>Copiar comando</Button>}
          <Button size="sm" variant="ghost" disabled={rollingBack} onClick={() => void query.refetch()}>Volver a comprobar</Button>
        </Actions>
      </Notice>
    );
  }

  if (!status || status.state === 'current' || hidden) return null;

  if (updating) {
    return (
      <Notice tone="info">
        <p>Actualizando el espacio «{space.name}». Puede tardar unos minutos; no cierres {APP_NAME}.</p>
      </Notice>
    );
  }

  if (status.state === 'app_update_available' || status.state === 'app_update_required') {
    const blocking = status.state === 'app_update_required';
    return (
      <Notice tone={blocking ? 'danger' : 'info'}>
        <p>
          {blocking
            ? `El espacio «${space.name}» usa una versión más nueva de ${APP_NAME}. Instala la última versión para seguir usándolo.`
            : `Hay una versión más nueva de ${APP_NAME}. Instálala cuando puedas.`}
        </p>
        {!blocking && <Actions><Button size="sm" variant="ghost" onClick={() => setHidden(true)}>Entendido</Button></Actions>}
      </Notice>
    );
  }

  const blocking = status.blocking;
  const lead = blocking
    ? `El espacio «${space.name}» necesita una actualización para seguir funcionando con esta versión de ${APP_NAME}.`
    : `Hay una actualización para el espacio «${space.name}». El espacio sigue funcionando mientras tanto.`;

  if (status.canUpdate) {
    return (
      <Notice tone={blocking ? 'danger' : 'info'}>
        <p>{lead}</p>
        {failure && <FailureText failure={failure} />}
        <Actions>
          <Button size="sm" onClick={() => void update()}>{failure ? 'Reintentar' : 'Actualizar'}</Button>
          {failure && needsCloudflareLogin(failure.code) && (
            <Button size="sm" variant="outline" onClick={() => void connect(failure.code === 'cloudflare_account_unavailable')}>Conectar Cloudflare</Button>
          )}
          {!blocking && !failure && <Button size="sm" variant="ghost" onClick={() => setHidden(true)}>Ahora no</Button>}
        </Actions>
        <AutoUpdateSwitch space={space} status={status} onChange={() => void query.refetch()} />
      </Notice>
    );
  }

  return (
    <Notice tone={blocking ? 'danger' : 'info'}>
      <p>{lead}</p>
      <p>{status.reason === 'not_on_this_computer'
        ? 'Este equipo todavía no sabe dónde está el espacio en Cloudflare. Actualízalo una vez desde el equipo donde lo creaste. Después podrás hacerlo desde cualquier equipo con tu sesión de Wrangler.'
        : `Solo ${ownerLabel(status)} puede aplicarla.`}</p>
      <Actions>
        {status.reason === 'owner_must_update' && (
          <Button size="sm" variant="outline" onClick={() => void copyMessage(space, status)}>Copiar mensaje</Button>
        )}
        <Button size="sm" variant="ghost" onClick={() => void query.refetch()}>Volver a comprobar</Button>
        {!blocking && <Button size="sm" variant="ghost" onClick={() => setHidden(true)}>Ahora no</Button>}
      </Actions>
    </Notice>
  );
}

const ownerLabel = (status: SpaceUpdateStatus) =>
  status.owner ? (status.owner.displayName ? `${status.owner.displayName} (${status.owner.email})` : status.owner.email) : 'la persona propietaria';

async function copyMessage(space: SpaceReference, status: SpaceUpdateStatus) {
  const text = ownerUpdateMessage(space.name, status.owner?.displayName ?? null, status.blocking);
  try {
    await navigator.clipboard.writeText(text);
    toast.success('Se copió el mensaje. Envíaselo a la persona propietaria del espacio.');
  } catch { toast.error('No se pudo copiar. Escríbele a la persona propietaria del espacio.'); }
}

async function copyRestore(command: string) {
  try {
    await navigator.clipboard.writeText(command);
    toast.success('Se copió el comando.');
  } catch { toast.error('No se pudo copiar el comando.'); }
}

async function connect(switchAccount: boolean) {
  try {
    await connectCloudflare(switchAccount);
    toast.success('Se conectó Cloudflare. Vuelve a actualizar el espacio.');
  } catch (error) { toast.error(error instanceof Error && error.message ? error.message : 'No se pudo conectar Cloudflare.'); }
}

function FailureText({ failure }: { failure: { code: string; detail?: string } }) {
  return (
    <div className="space-y-1">
      <p className="font-medium text-foreground">{updateErrorMessage(failure.code)}</p>
      {failure.detail && <p className="break-words font-mono text-[11px]">{failure.detail}</p>}
    </div>
  );
}

function AutoUpdateSwitch({ space, status, onChange }: { space: SpaceReference; status: SpaceUpdateStatus; onChange: () => void }) {
  const [busy, setBusy] = useState(false);
  const id = `space-auto-update-${space.key}`;
  async function toggle(auto: boolean) {
    setBusy(true);
    try { await setSpaceAutoUpdate(space, auto); onChange(); }
    catch { toast.error('No se pudo guardar la preferencia.'); }
    finally { setBusy(false); }
  }
  return (
    <div className="flex items-center gap-2">
      <Switch id={id} checked={status.auto} disabled={busy} onCheckedChange={(value) => void toggle(value)} />
      <Label htmlFor={id} className="text-xs font-normal text-muted-foreground">Actualizar automáticamente al abrir el espacio</Label>
    </div>
  );
}

function Notice({ tone, children }: { tone: 'info' | 'danger'; children: React.ReactNode }) {
  return (
    <div role={tone === 'danger' ? 'alert' : 'status'}
      className={`mx-4 mt-3 flex flex-col gap-2 rounded-lg border px-4 py-3 text-sm sm:mx-6 md:mx-10 ${tone === 'danger'
        ? 'border-destructive/40 bg-destructive-subtle text-destructive-subtle-foreground'
        : 'border-border bg-warning-surface text-warning-surface-foreground'}`}>
      {children}
    </div>
  );
}

const Actions = ({ children }: { children: React.ReactNode }) => <div className="flex flex-wrap items-center gap-2">{children}</div>;
