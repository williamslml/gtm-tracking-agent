'use client';

/**
 * Crear un espacio o unirse a uno necesita la clave de la cuenta, que el
 * proceso principal solo guarda en memoria. Después de reiniciar la app se pide
 * la contraseña una vez para volver a tenerla.
 */
import { useCallback, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { KeyRound } from 'lucide-react';
import { getIdentitySession, unlock } from '../lib/desktop-identity';
import { errorMessage } from '../lib/error-message';
import { DESKTOP_IDENTITY_KEY } from '../hooks/use-desktop-identity';
import { Button } from './ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from './ui/dialog';
import { Input } from './ui/input';
import { Label } from './ui/label';

export function useUnlockGate() {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [email, setEmail] = useState('');
  const resolver = useRef<((unlocked: boolean) => void) | null>(null);

  const settle = useCallback((unlocked: boolean) => {
    resolver.current?.(unlocked);
    resolver.current = null;
    setOpen(false);
  }, []);

  /** `true` si la cuenta ya está lista o la persona confirmó su contraseña; `false` si cerró el diálogo. */
  const ensureUnlocked = useCallback(async (): Promise<boolean> => {
    const session = await getIdentitySession();
    if (!session.account) throw new Error('Tu sesión terminó. Inicia sesión para continuar.');
    if (session.unlocked) return true;
    setEmail(session.account.email);
    setOpen(true);
    return new Promise<boolean>((resolve) => { resolver.current = resolve; });
  }, []);

  const dialog = (
    <UnlockDialog
      open={open}
      email={email}
      onUnlocked={() => { void queryClient.invalidateQueries({ queryKey: DESKTOP_IDENTITY_KEY }); settle(true); }}
      onClose={() => settle(false)}
    />
  );

  return { ensureUnlocked, unlockDialog: dialog };
}

function UnlockDialog({ open, email, onUnlocked, onClose }: { open: boolean; email: string; onUnlocked: () => void; onClose: () => void }) {
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!password || busy) return;
    setBusy(true);
    setError('');
    try {
      await unlock(password);
      setPassword('');
      onUnlocked();
    } catch (cause) {
      setError(errorMessage(cause, 'No se pudo confirmar la contraseña. Inténtalo nuevamente.'));
    } finally { setBusy(false); }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next && !busy) { setPassword(''); setError(''); onClose(); } }}>
      <DialogContent className="max-w-md">
        <DialogHeader icon={KeyRound}>
          <DialogTitle>Confirma tu contraseña</DialogTitle>
          <DialogDescription>Para crear un espacio o unirte a uno necesitamos confirmar que eres tú en este equipo.</DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="flex flex-col gap-4">
          <p className="break-all text-sm text-muted-foreground">{email}</p>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="unlock-password">Contraseña</Label>
            <Input id="unlock-password" type="password" autoComplete="current-password" autoFocus value={password} onChange={(event) => setPassword(event.target.value)} />
          </div>
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
          <Button type="submit" disabled={busy || !password}>{busy ? 'Confirmando…' : 'Confirmar'}</Button>
        </form>
      </DialogContent>
    </Dialog>
  );
}
