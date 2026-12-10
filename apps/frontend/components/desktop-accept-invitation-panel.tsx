'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { useQueryClient } from '@tanstack/react-query';
import { clearSessionData } from '../lib/session-data';
import { useDesktopIdentity } from '../hooks/use-desktop-identity';
import { useDesktopSpaces } from '../hooks/use-desktop-spaces';
import { acceptInvitation, invitationEmail, isResetLink, signOut } from '../lib/desktop-identity';
import { MIN_PASSWORD_LENGTH, normalizeEmail } from '../lib/account-rules';
import { finishOnboarding, getOnboardingStep, setOnboardingStep } from '../lib/desktop-onboarding';
import { errorMessage } from '../lib/error-message';
import { joinSpace } from '../lib/space-client';
import { Button } from './ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from './ui/card';
import { Input } from './ui/input';
import { Label } from './ui/label';
import { useUnlockGate } from './desktop-unlock-dialog';
import { validateAccountForm } from './desktop-login-panel';

export function DesktopAcceptInvitationPanel() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { account, isLoading } = useDesktopIdentity();
  const { reload, select } = useDesktopSpaces();
  const { ensureUnlocked, unlockDialog } = useUnlockGate();
  const [link, setLink] = useState<string | null | undefined>(undefined);
  const [linkError, setLinkError] = useState(false);
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);

  // Sin el `catch`, un fallo al leer la invitación dejaba «Cargando…» para siempre.
  useEffect(() => {
    let active = true;
    const desktop = window.desktopBridge;
    if (!desktop) { setLink(null); return; }
    setLinkError(false);
    desktop.getPendingInvitation().then(
      // Un enlace para restablecer la contraseña se usa en la pantalla de acceso.
      (value) => { if (active) setLink(value && !isResetLink(value) ? value : null); },
      () => { if (active) { setLink(null); setLinkError(true); } }
    );
    return () => { active = false; };
  }, [attempt]);

  useEffect(() => {
    if (!isLoading && account && getOnboardingStep(account.id) === 'profile') router.replace('/complete-profile');
  }, [isLoading, account, router]);

  async function join() {
    if (!link || !account || busy) return;
    setBusy(true);
    try {
      if (!(await ensureUnlocked())) return;
      const joined = await joinSpace(link, account.displayName ?? account.email);
      await window.desktopBridge?.clearPendingInvitation(link);
      finishOnboarding(account.id);
      try {
        await reload();
        await select(joined.space);
        if (joined.email === account.id) toast.success(`Ya eres parte de ${joined.space.name}.`);
        else toast.info(`Ya eres parte de ${joined.space.name}. En este espacio figuras como ${joined.email}, el correo de la invitación.`);
      } catch {
        toast.info('Ya eres parte del espacio. Elígelo en la lista cuando tengas conexión.');
      }
      router.replace('/');
    } catch (error) {
      toast.error(errorMessage(error, 'No se pudo aceptar la invitación.'));
    } finally { setBusy(false); }
  }

  async function discard() {
    try {
      if (link) await window.desktopBridge?.clearPendingInvitation(link);
      router.replace('/');
    } catch {
      toast.error('No se pudo descartar la invitación. Inténtalo nuevamente.');
    }
  }

  async function switchAccount() {
    try {
      await signOut();
      clearSessionData(queryClient);
    } catch {
      toast.error('No se pudo cerrar la sesión. Inténtalo nuevamente.');
    }
  }

  const loading = isLoading || link === undefined;

  return <main className="flex min-h-screen items-center justify-center bg-background p-6">
    <Card className="w-full max-w-md">
      <CardHeader>
        <CardTitle>Invitación a un espacio</CardTitle>
        <CardDescription>
          {loading ? 'Cargando…'
            : linkError ? 'No se pudo leer la invitación.'
            : !link ? 'No hay una invitación disponible.'
            : account ? 'Confirma para unirte desde este equipo. El enlace solo sirve una vez.'
            : 'Crea tu cuenta para unirte. El enlace solo sirve una vez.'}
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {loading ? null
          : linkError ? <Button variant="outline" onClick={() => setAttempt((current) => current + 1)}>Reintentar</Button>
          : !link ? <Button variant="outline" onClick={() => router.replace(account ? '/' : '/login')}>Volver</Button>
          : !account ? <InvitationSignUp link={link} onDiscard={() => void discard()} />
          : <>
            <p className="break-all text-sm text-muted-foreground">Sesión iniciada como {account.email}.</p>
            <button type="button" className="self-start text-sm text-muted-foreground underline underline-offset-4" disabled={busy} onClick={() => void switchAccount()}>Usar otra cuenta</button>
            <Button disabled={busy} onClick={() => void join()}>{busy ? 'Uniendo…' : 'Unirme'}</Button>
            <Button variant="ghost" disabled={busy} onClick={() => void discard()}>Descartar invitación</Button>
          </>}
        {unlockDialog}
      </CardContent>
    </Card>
  </main>;
}

/** Cuenta nueva desde la invitación: el correo es el de la invitación; solo faltan contraseña y nombre. */
function InvitationSignUp({ link, onDiscard }: { link: string; onDiscard: () => void }) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const linkedEmail = invitationEmail(link);
  const [email, setEmail] = useState(linkedEmail);
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (busy) return;
    const problem = validateAccountForm({ email, password, checkPassword: true }) ?? (displayName.trim() ? null : 'Escribe tu nombre para continuar.');
    if (problem) { setError(problem); return; }
    setBusy(true);
    setError('');
    try {
      await acceptInvitation({ link, email, password, displayName });
      await window.desktopBridge?.clearPendingInvitation(link).catch(() => undefined);
      // El nombre ya está: falta la conexión con Google y el espacio queda listo.
      setOnboardingStep(normalizeEmail(email), 'google');
      clearSessionData(queryClient);
      router.replace('/complete-profile');
    } catch (cause) {
      setError(errorMessage(cause, 'No se pudo aceptar la invitación. Inténtalo nuevamente.'));
    } finally { setBusy(false); }
  }

  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-4">
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="invitation-email">Correo</Label>
        <Input id="invitation-email" type="email" autoComplete="email" value={email} readOnly={!!linkedEmail} onChange={(event) => setEmail(event.target.value)} />
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="invitation-password">Contraseña</Label>
        <Input id="invitation-password" type="password" autoComplete="new-password" value={password} onChange={(event) => setPassword(event.target.value)} />
        <p className="text-xs text-muted-foreground">Usa al menos {MIN_PASSWORD_LENGTH} caracteres.</p>
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="invitation-name">Nombre</Label>
        <Input id="invitation-name" autoComplete="name" maxLength={100} value={displayName} onChange={(event) => setDisplayName(event.target.value)} />
      </div>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      <Button type="submit" disabled={busy || !email.trim() || !password || !displayName.trim()}>{busy ? 'Uniendo…' : 'Crear cuenta y unirme'}</Button>
      <Button type="button" variant="ghost" disabled={busy} onClick={() => router.push('/login')}>Ya tengo cuenta</Button>
      <Button type="button" variant="ghost" disabled={busy} onClick={onDiscard}>Descartar invitación</Button>
    </form>
  );
}
