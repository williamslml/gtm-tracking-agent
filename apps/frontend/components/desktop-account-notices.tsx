'use client';

/**
 * Después de entrar: avisa si quien organiza un espacio cambió la contraseña de
 * la persona (con un enlace o una invitación nueva), en qué espacios se llevó la
 * contraseña nueva y cuáles siguen con la anterior, con la acción para resolverlos.
 * Los avisos se muestran una vez por equipo; quien decide cuáles es el proceso principal.
 */
import { useEffect, useState } from 'react';
import { ShieldAlert } from 'lucide-react';
import type { AccountNotice, AccountNotices } from '../lib/desktop-api';
import { dismissAccountNotices, getAccountNotices, updateOldPassword } from '../lib/desktop-identity';
import { errorMessage } from '../lib/error-message';
import { Button } from './ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from './ui/dialog';
import { Input } from './ui/input';
import { Label } from './ui/label';

const dateFormat = new Intl.DateTimeFormat('es', { dateStyle: 'long', timeStyle: 'short' });

function actor(notice: AccountNotice): string {
  const { displayName, email } = notice.by;
  if (displayName && email) return `${displayName} (${email})`;
  return displayName || email || 'la persona propietaria del espacio';
}

/** Texto de un aviso: dónde, quién y cuándo. */
export function noticeText(notice: AccountNotice): string {
  const when = dateFormat.format(new Date(notice.createdAt * 1000));
  return notice.kind === 'reinvited'
    ? `En «${notice.spaceName}», ${actor(notice)} te volvió a invitar y tu contraseña de ese espacio cambió el ${when}. Se cerró la sesión en tus otros equipos.`
    : `En «${notice.spaceName}», ${actor(notice)} generó un enlace y con él se cambió tu contraseña de ese espacio el ${when}.`;
}

const names = (items: Array<{ name: string }>) => items.map((item) => `«${item.name}»`).join(', ');

const isEmpty = (data: AccountNotices) =>
  !data.notices.length && !data.passwordStatus.updated.length && !data.passwordStatus.stale.length;

export function DesktopAccountNotices() {
  const [data, setData] = useState<AccountNotices | null>(null);
  const [closed, setClosed] = useState(false);
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let active = true;
    if (!window.desktopBridge?.identity?.notices) return;
    getAccountNotices().then((result) => { if (active) setData(result); }).catch(() => undefined);
    return () => { active = false; };
  }, []);

  async function close() {
    if (busy) return;
    setClosed(true);
    setPassword('');
    setError('');
    await dismissAccountNotices().catch(() => undefined);
  }

  async function update(event: React.FormEvent) {
    event.preventDefault();
    if (!password || busy) return;
    setBusy(true);
    setError('');
    try {
      await updateOldPassword(password);
      setPassword('');
      setData(await getAccountNotices());
    } catch (cause) {
      setError(errorMessage(cause, 'No se pudieron actualizar los espacios. Inténtalo nuevamente.'));
    } finally {
      setBusy(false);
    }
  }

  if (!data || closed || isEmpty(data)) return null;
  const { notices, passwordStatus } = data;

  return (
    <Dialog open onOpenChange={(next) => { if (!next) void close(); }}>
      <DialogContent className="max-w-lg">
        <DialogHeader icon={ShieldAlert}>
          <DialogTitle>Cambios en tu cuenta</DialogTitle>
          <DialogDescription>Revisa lo que cambió desde la última vez que entraste en este equipo.</DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-4 text-sm">
          {notices.length > 0 && (
            <div className="flex flex-col gap-2 rounded-lg border border-border bg-muted p-3">
              <ul className="flex list-disc flex-col gap-2 pl-5 text-foreground">
                {notices.map((notice) => <li key={notice.id}>{noticeText(notice)}</li>)}
              </ul>
              <p className="text-muted-foreground">
                Si no lo pediste, habla con esa persona: puede entrar a tu cuenta en ese espacio, pero no puede leer tu historial de chat privado.
              </p>
            </div>
          )}
          {passwordStatus.updated.length > 0 && (
            <p className="text-foreground">Actualizamos tu contraseña en {names(passwordStatus.updated)}.</p>
          )}
          {passwordStatus.stale.length > 0 && (
            <form onSubmit={update} className="flex flex-col gap-3 rounded-lg border border-border p-3">
              <p className="text-foreground">
                {passwordStatus.stale.length === 1 ? 'Este espacio sigue' : 'Estos espacios siguen'} con tu contraseña anterior: {names(passwordStatus.stale)}.
                Escríbela para usar la actual en todos.
              </p>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="old-password">Contraseña anterior</Label>
                <Input id="old-password" type="password" autoComplete="off" value={password} onChange={(event) => setPassword(event.target.value)} />
              </div>
              {error && <p role="alert" className="text-destructive">{error}</p>}
              <Button type="submit" disabled={busy || !password}>{busy ? 'Actualizando…' : 'Actualizar espacios'}</Button>
              <p className="text-xs text-muted-foreground">Si no la recuerdas, pide un enlace nuevo a la persona propietaria de ese espacio.</p>
            </form>
          )}
          <Button type="button" variant={passwordStatus.stale.length ? 'outline' : 'default'} disabled={busy} onClick={() => void close()}>
            Entendido
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
