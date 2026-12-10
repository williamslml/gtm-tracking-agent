'use client';

import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { toast } from 'sonner';
import { AlertTriangle, Copy, Crown, KeyRound, Mail, MonitorSmartphone, UserPlus } from 'lucide-react';
import {
  createPasswordReset, forgetSpace, getSpace, inviteMember, joinSpace, leaveSpace, listInvitations, listMembers, removeDevice, removeMember,
  revokeInvitation, setPublishPermission, type SpaceMember, type SpaceReference,
} from '../lib/space-client';
import { createSpaceInvitationLink } from '../lib/space-invitation-link';
import { useDesktopIdentity } from '../hooks/use-desktop-identity';
import { useUnlockGate } from './desktop-unlock-dialog';
import { useDesktopSpaces } from '../hooks/use-desktop-spaces';
import { DesktopWorkspacePicker } from './desktop-workspace-picker';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { Label } from './ui/label';
import { Skeleton } from './ui/skeleton';
import { Switch } from './ui/switch';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter,
  AlertDialogHeader, AlertDialogTitle,
} from './ui/alert-dialog';
import { errorMessage as message } from '../lib/error-message';

type Confirmation = { title: string; description: string; action: string; run: () => Promise<void> };

const initials = (name: string) => name.trim().split(/\s+/).slice(0, 2).map((part) => part[0]?.toUpperCase()).join('') || '?';
const date = (seconds: number) => new Date(seconds * 1000).toLocaleDateString('es');

export function DesktopSpacesPanel() {
  const { account: user, isLoading } = useDesktopIdentity();
  const { selected: activeSpace, select, clear, reload } = useDesktopSpaces();
  const { ensureUnlocked, unlockDialog } = useUnlockGate();
  const [choosingSpace, setChoosingSpace] = useState(false);
  const [inviteLink, setInviteLink] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);

  if (isLoading) return <Skeleton className="h-64 w-full" />;
  if (!user) return null;

  async function join() {
    if (!user || !inviteLink.trim()) return;
    setBusy(true);
    try {
      if (!(await ensureUnlocked())) return;
      const joined = await joinSpace(inviteLink.trim(), user.displayName ?? user.email);
      setInviteLink('');
      try {
        await reload();
        await select(joined.space);
        toast.success(`Ya eres parte de ${joined.space.name}.`);
      } catch {
        toast.info('Ya eres parte del espacio. Elígelo en la lista cuando tengas conexión.');
      }
    } catch (error) { toast.error(message(error, 'No se pudo aceptar la invitación.')); }
    finally { setBusy(false); }
  }

  async function confirm() {
    if (!confirmation) return;
    setBusy(true);
    try { await confirmation.run(); }
    catch (error) { toast.error(message(error, 'No se pudo completar la acción.')); }
    finally { setBusy(false); setConfirmation(null); }
  }

  return (
    <div className="flex flex-col gap-8">
      <section className="flex flex-col gap-2.5">
        <h2 className="text-base font-semibold text-foreground">Unirte a un espacio</h2>
        <p className="text-sm text-muted-foreground">Pega el enlace de la invitación que recibiste.</p>
        <form onSubmit={(event) => { event.preventDefault(); void join(); }} className="flex flex-col gap-3 sm:flex-row sm:items-end">
          <div className="flex-1 space-y-2"><Label htmlFor="invite-link">Enlace de invitación</Label><Input id="invite-link" autoComplete="off" value={inviteLink} onChange={(event) => setInviteLink(event.target.value)} /></div>
          <Button type="submit" disabled={busy || !inviteLink.trim()}>Unirme</Button>
        </form>
      </section>

      {activeSpace ? (
        <ActiveSpace key={activeSpace.key} uid={user.id} space={activeSpace} busy={busy} setBusy={setBusy}
          ask={setConfirmation} onGone={async () => { clear(); await reload(); }} />
      ) : (
        <div className="flex flex-col items-start gap-3 rounded-lg border border-dashed border-border p-4">
          <p className="text-sm text-muted-foreground">Elige un espacio para ver y administrar a sus integrantes.</p>
          <Button size="sm" variant="outline" onClick={() => setChoosingSpace(true)}>Elegir o crear un espacio</Button>
        </div>
      )}
      {choosingSpace && <DesktopWorkspacePicker startOpen hideTrigger onDismiss={() => setChoosingSpace(false)} />}
      {unlockDialog}

      <AlertDialog open={confirmation !== null} onOpenChange={(open) => { if (!open) setConfirmation(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader icon={AlertTriangle}>
            <AlertDialogTitle>{confirmation?.title}</AlertDialogTitle>
            <AlertDialogDescription>{confirmation?.description}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancelar</AlertDialogCancel>
            <AlertDialogAction disabled={busy} onClick={(event) => { event.preventDefault(); void confirm(); }}>{confirmation?.action}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

function ActiveSpace({ uid, space, busy, setBusy, ask, onGone }: {
  uid: string;
  space: SpaceReference;
  busy: boolean;
  setBusy: (busy: boolean) => void;
  ask: (confirmation: Confirmation) => void;
  onGone: () => Promise<void>;
}) {
  const [email, setEmail] = useState('');
  const [invitation, setInvitation] = useState<{ link: string; email: string; existingMember: boolean } | null>(null);
  const [resetLink, setResetLink] = useState<{ link: string; name: string } | null>(null);
  const query = useQuery({
    queryKey: ['space-members', uid, space.key],
    queryFn: async () => {
      const details = await getSpace(space);
      const [members, invitations] = await Promise.all([
        listMembers(space),
        details.member.role === 'owner' ? listInvitations(space) : Promise.resolve([]),
      ]);
      return { details, members, invitations };
    },
    retry: false,
    staleTime: 0,
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });

  /** Ejecuta una acción, avisa el resultado y vuelve a leer el espacio. */
  async function act(action: () => Promise<unknown>, success: string) {
    setBusy(true);
    try {
      await action();
      toast.success(success);
      await query.refetch();
    } catch (error) { toast.error(message(error, 'No se pudo completar la acción.')); }
    finally { setBusy(false); }
  }

  async function copy(link: string) {
    try {
      await navigator.clipboard.writeText(link);
      toast.success('Enlace copiado.');
    } catch { toast.error('No se pudo copiar. Selecciona el enlace y cópialo a mano.'); }
  }

  /** Genera el enlace para que esa persona elija una contraseña nueva y lo copia. */
  async function createReset(member: SpaceMember) {
    const name = member.displayName || member.email;
    setBusy(true);
    try {
      const { link } = await createPasswordReset(space, member.id);
      setResetLink({ link, name });
      try {
        await navigator.clipboard.writeText(link);
        toast.success(`Copiaste el enlace para ${name}. Compártelo solo con esa persona.`);
      } catch {
        toast.info('El enlace está listo. Cópialo a mano y compártelo solo con esa persona.');
      }
    } catch (error) { toast.error(message(error, 'No se pudo generar el enlace. Inténtalo nuevamente.')); }
    finally { setBusy(false); }
  }

  async function createInvitation() {
    if (!email.trim()) return;
    setBusy(true);
    try {
      const result = await inviteMember(space, email.trim());
      setInvitation({ link: createSpaceInvitationLink(space.workerUrl, result.token, result.email), email: result.email, existingMember: result.existingMember });
      setEmail('');
      toast.success('La invitación está lista. Copia el enlace y compártelo.');
      await query.refetch();
    } catch (error) { toast.error(message(error, 'No se pudo crear la invitación.')); }
    finally { setBusy(false); }
  }

  if (query.isPending) return <Skeleton className="h-48 w-full" />;
  if (query.isError) {
    // Sin acceso, el espacio ya salió de la lista de este equipo: no hay nada que reintentar.
    const revoked = (query.error as { code?: string }).code === 'access_revoked';
    return (
      <div className="flex flex-col items-start gap-3 rounded-lg border border-border bg-destructive-subtle p-4">
        <p className="text-sm text-foreground">{message(query.error, 'No se pudo cargar el espacio.')}</p>
        <div className="flex flex-wrap gap-2">
          {!revoked && <Button size="sm" variant="outline" onClick={() => void query.refetch()}>Reintentar</Button>}
          {!revoked && space.role === 'member' && <Button size="sm" variant="ghost" onClick={() => ask({
            title: `¿Quitar ${space.name} de este equipo?`,
            description: 'Dejará de aparecer en tu lista. Para volver a agregarlo vas a necesitar un enlace de invitación.',
            action: 'Quitar de este equipo',
            run: async () => { await forgetSpace(space); await onGone(); },
          })}>Quitar de este equipo</Button>}
          <Button size="sm" variant="ghost" onClick={() => void onGone()}>Elegir otro espacio</Button>
        </div>
      </div>
    );
  }

  const { details, members, invitations } = query.data;
  const me = details.member;
  const isOwner = me.role === 'owner';

  return (
    <section className="flex flex-col gap-8">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-center gap-3">
          <span aria-hidden="true" className="flex size-10 shrink-0 items-center justify-center rounded-full bg-primary/10 text-sm font-semibold text-primary">{initials(details.name)}</span>
          <div><h3 className="text-base font-semibold">{details.name}</h3><p className="mt-1 break-all text-sm text-muted-foreground">{space.workerUrl}</p></div>
        </div>
        <Button size="sm" variant="outline" disabled={busy || query.isFetching} onClick={() => void query.refetch()}>Actualizar integrantes</Button>
      </div>

      {isOwner && <div className="flex flex-col gap-2.5">
        <h2 className="text-base font-semibold text-foreground">Invitar al espacio</h2>
        <p className="text-sm text-muted-foreground">Cada enlace sirve una vez y para un solo equipo. Vence en siete días.</p>
        <form onSubmit={(event) => { event.preventDefault(); void createInvitation(); }} className="flex flex-col gap-3 sm:flex-row sm:items-end">
          <div className="relative flex-1"><Mail className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" /><Input aria-label="Correo electrónico" className="pl-9" type="email" value={email} onChange={(event) => setEmail(event.target.value)} placeholder="alguien@ejemplo.com" /></div>
          <Button type="submit" className="gap-2" disabled={busy || !email.trim()}><UserPlus className="h-4 w-4" aria-hidden="true" />Invitar</Button>
        </form>
        {invitation && <div className="space-y-2 rounded-lg border border-border bg-muted/40 p-3">
          <p className="text-sm text-foreground">{invitation.existingMember
            ? `${invitation.email} ya forma parte del espacio. Este enlace le permite sumar otro equipo.`
            : `Enlace para ${invitation.email}.`}</p>
          <p className="break-all font-mono text-xs text-muted-foreground">{invitation.link}</p>
          <Button size="sm" variant="outline" className="gap-2" onClick={() => void copy(invitation.link)}><Copy className="h-3.5 w-3.5" aria-hidden="true" />Copiar enlace</Button>
        </div>}
      </div>}

      {isOwner && <div className="space-y-3">
        <h4 className="text-sm font-semibold">Invitaciones pendientes</h4>
        {invitations.length === 0 ? <p className="rounded-lg border border-dashed border-border p-4 text-sm text-muted-foreground">No hay invitaciones pendientes.</p>
          : <div className="divide-y divide-border rounded-lg border border-border">{invitations.map((pending) => (
            <div key={pending.id} className="flex items-center justify-between gap-3 p-3">
              <span className="min-w-0"><span className="block truncate text-sm font-medium">{pending.email}</span><span className="text-xs text-muted-foreground">Vence el {date(pending.expiresAt)}</span></span>
              <Button size="sm" variant="outline" disabled={busy} onClick={() => void act(async () => { await revokeInvitation(space, pending.id); setInvitation(null); }, 'Se revocó la invitación.')}>Revocar</Button>
            </div>
          ))}</div>}
      </div>}

      <div className="flex flex-col gap-2.5">
        <h2 className="text-base font-semibold text-foreground">Integrantes del espacio</h2>
        <p className="text-sm text-muted-foreground">Quien puede publicar aprueba publicaciones desde la aplicación. En Google, esa persona también necesita permiso de publicación en GTM.</p>
        {resetLink && <div className="space-y-2 rounded-lg border border-border bg-muted/40 p-3">
          <p className="text-sm text-foreground">Enlace para que {resetLink.name} elija una contraseña nueva. Sirve una vez y vence en 24 horas.</p>
          <p className="break-all font-mono text-xs text-muted-foreground">{resetLink.link}</p>
          <Button size="sm" variant="outline" className="gap-2" onClick={() => void copy(resetLink.link)}><Copy className="h-3.5 w-3.5" aria-hidden="true" />Copiar enlace</Button>
        </div>}
        <div className="divide-y divide-border overflow-hidden rounded-lg border border-border">
          {members.map((member) => (
            <MemberRow key={member.id} member={member} isOwner={isOwner} isSelf={member.id === me.id} busy={busy}
              onPublishChange={(canPublish) => void act(() => setPublishPermission(space, member.id, canPublish),
                canPublish ? 'Esta persona ya puede publicar.' : 'Esta persona ya no puede publicar.')}
              onResetPassword={() => void createReset(member)}
              onRemove={(name) => ask({
                title: `¿Quitar el acceso de ${name}?`,
                description: 'Esta persona dejará de acceder al espacio desde todos sus equipos.',
                action: 'Quitar acceso',
                run: async () => { await removeMember(space, member.id); toast.success('Se quitó el acceso.'); await query.refetch(); },
              })}
              onRemoveDevice={(deviceId) => ask({
                title: '¿Quitar este equipo?',
                description: 'Ese equipo dejará de acceder al espacio. Para volver a usarlo vas a necesitar una invitación nueva.',
                action: 'Quitar equipo',
                run: async () => { await removeDevice(space, deviceId); toast.success('Se quitó el equipo.'); await query.refetch(); },
              })} />
          ))}
        </div>
      </div>

      {!isOwner && <Button size="sm" variant="destructive" className="self-start" disabled={busy} onClick={() => ask({
        title: `¿Salir de ${details.name}?`,
        description: 'Dejarás de acceder al espacio. Para volver vas a necesitar una invitación nueva.',
        action: 'Salir del espacio',
        run: async () => { await leaveSpace(space); toast.success('Saliste del espacio.'); await onGone(); },
      })}>Salir del espacio</Button>}
    </section>
  );
}

function MemberRow({ member, isOwner, isSelf, busy, onPublishChange, onResetPassword, onRemove, onRemoveDevice }: {
  member: SpaceMember;
  isOwner: boolean;
  isSelf: boolean;
  busy: boolean;
  onPublishChange: (canPublish: boolean) => void;
  onResetPassword: () => void;
  onRemove: (name: string) => void;
  onRemoveDevice: (deviceId: string) => void;
}) {
  const name = member.displayName || member.email;
  const organizer = member.role === 'owner';
  // Solo hay algo que administrar cuando existe un equipo distinto del actual.
  const showDevices = member.devices.some((device) => !device.current);
  const switchId = `publish-${member.id}`;

  return (
    <div className="space-y-2 px-4 py-3">
      <div className="flex flex-wrap items-center gap-3">
        <span aria-hidden="true" className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-primary/25 to-primary/10 text-sm font-medium text-primary">{initials(name)}</span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm">{name}{isSelf && <span className="text-muted-foreground"> (tú)</span>}</span>
          {member.displayName && <span className="block truncate text-xs text-muted-foreground">{member.email}</span>}
        </span>
        <span className={`inline-flex items-center gap-1 rounded-full px-3 py-1 text-xs font-semibold uppercase tracking-wide ${organizer ? 'bg-warning-subtle text-warning-subtle-foreground' : 'bg-muted text-muted-foreground'}`}>
          {organizer ? 'Propietario' : 'Integrante'}{organizer && <Crown className="h-3 w-3" aria-hidden="true" />}
        </span>
        {isOwner && !organizer ? (
          <span className="flex items-center gap-2">
            <Switch id={switchId} aria-label={`Puede publicar: ${name}`} checked={member.canPublish} disabled={busy} onCheckedChange={onPublishChange} />
            <Label htmlFor={switchId} className="text-xs text-muted-foreground">Puede publicar</Label>
          </span>
        ) : (
          <span className="text-xs text-muted-foreground">{member.canPublish ? 'Puede publicar' : 'No puede publicar'}</span>
        )}
        {isOwner && !isSelf && <Button size="sm" variant="ghost" className="gap-2" disabled={busy} onClick={onResetPassword}><KeyRound className="h-3.5 w-3.5" aria-hidden="true" />Restablecer contraseña</Button>}
        {isOwner && !organizer && <Button size="sm" variant="outline" disabled={busy} onClick={() => onRemove(name)}>Quitar acceso</Button>}
      </div>
      {showDevices && <ul className="space-y-1 pl-12">
        {member.devices.map((device) => (
          <li key={device.id} className="flex items-center justify-between gap-3 text-xs text-muted-foreground">
            <span className="flex items-center gap-2"><MonitorSmartphone className="h-3.5 w-3.5" aria-hidden="true" />{device.current ? 'Este equipo' : `Equipo agregado el ${date(device.createdAt)}`}</span>
            {!device.current && <Button size="sm" variant="ghost" disabled={busy} onClick={() => onRemoveDevice(device.id)}>Quitar equipo</Button>}
          </li>
        ))}
      </ul>}
    </div>
  );
}
