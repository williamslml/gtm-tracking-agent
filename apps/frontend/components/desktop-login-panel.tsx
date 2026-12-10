'use client';

/**
 * Acceso en la app de escritorio: correo y contraseña, iguales en cualquier
 * equipo. Las claves se derivan en el proceso principal; aquí solo se valida
 * lo básico para avisar antes de enviar.
 */
import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useQueryClient } from '@tanstack/react-query';
import { APP_NAME } from '../lib/app-name';
import { emailProblem, isPasswordLongEnough, MIN_PASSWORD_LENGTH, normalizeEmail } from '../lib/account-rules';
import { IdentityError, identityErrorMessage, isResetLink, resetPassword, signIn, signUp } from '../lib/desktop-identity';
import { errorMessage } from '../lib/error-message';
import { markOnboardingPending } from '../lib/desktop-onboarding';
import { clearSessionData } from '../lib/session-data';
import { DESKTOP_IDENTITY_KEY } from '../hooks/use-desktop-identity';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { Label } from './ui/label';
import { Checkbox } from './ui/checkbox';
import { Card, CardContent, CardHeader, CardTitle } from './ui/card';
import { AuthLayout } from './auth-layout';
import { Tabs, TabsList, TabsTrigger } from './ui/tabs';
import { ThemeToggle } from './theme-toggle';

type Mode = 'signin' | 'signup' | 'reset';

const DEAD_RESET_LINK = new Set(['reset_link_expired_or_used', 'invalid_link', 'invalid_reset_link']);

/** Primer problema del formulario, o `null` si se puede enviar. */
export function validateAccountForm(input: { email?: string; password: string; confirmation?: string; checkPassword: boolean }): string | null {
  if (input.email !== undefined) {
    const problem = emailProblem(input.email);
    if (problem) return identityErrorMessage(problem);
  }
  if (input.checkPassword && !isPasswordLongEnough(input.password)) return identityErrorMessage('password_too_short');
  if (input.confirmation !== undefined && input.password !== input.confirmation) return identityErrorMessage('passwords_do_not_match');
  return null;
}

export function DesktopLoginPanel() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const [mode, setMode] = useState<Mode>('signin');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [resetLink, setResetLink] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [remember, setRemember] = useState(true);
  const [hasInvitation, setHasInvitation] = useState(false);
  // «Crear cuenta» con un correo y una contraseña que ya tienen espacios.
  const [accountExists, setAccountExists] = useState(false);

  // Un enlace abierto desde el sistema puede ser una invitación o un restablecimiento.
  useEffect(() => {
    let active = true;
    void window.desktopBridge?.getPendingInvitation().then((link) => {
      if (!active || !link) return;
      if (isResetLink(link)) { setResetLink(link); setMode('reset'); }
      else setHasInvitation(true);
    }).catch(() => undefined);
    return () => { active = false; };
  }, []);

  function changeMode(next: Mode) {
    setMode(next);
    setError('');
    setAccountExists(false);
    setPassword('');
    setConfirmation('');
  }

  async function enter(destination: string) {
    // Lo consultado con otra cuenta no pasa a esta.
    clearSessionData(queryClient);
    await queryClient.invalidateQueries({ queryKey: DESKTOP_IDENTITY_KEY });
    router.replace(destination);
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (busy) return;
    const problem = mode === 'signin'
      ? validateAccountForm({ email, password, checkPassword: false })
      : mode === 'signup'
        ? validateAccountForm({ email, password, confirmation, checkPassword: true })
        : resetLink.trim() ? validateAccountForm({ password, confirmation, checkPassword: true }) : 'Pega el enlace que te compartió la persona propietaria de tu espacio.';
    if (problem) { setError(problem); return; }
    setBusy(true);
    setError('');
    setAccountExists(false);
    try {
      if (mode === 'signin') {
        await signIn(email, password, remember);
        const invitation = await window.desktopBridge?.getPendingInvitation().catch(() => null);
        await enter(invitation && !isResetLink(invitation) ? '/accept-invitation' : '/');
      } else if (mode === 'signup') {
        await signUp(email, password);
        markOnboardingPending(normalizeEmail(email), 'profile');
        await enter('/complete-profile');
      } else {
        await resetPassword(resetLink, password);
        if (isResetLink(resetLink)) await window.desktopBridge?.clearPendingInvitation(resetLink.trim()).catch(() => undefined);
        await enter('/');
      }
    } catch (cause) {
      // Un enlace que ya no sirve no debe volver a abrirse en cada inicio.
      if (mode === 'reset' && cause instanceof IdentityError && DEAD_RESET_LINK.has(cause.code)) {
        await window.desktopBridge?.clearPendingInvitation(resetLink.trim()).catch(() => undefined);
      }
      if (mode === 'signup' && cause instanceof IdentityError && cause.code === 'account_exists') setAccountExists(true);
      setError(errorMessage(cause, 'No se pudo completar el acceso. Inténtalo nuevamente.'));
    } finally {
      setBusy(false);
    }
  }

  const canSubmit = mode === 'signin'
    ? !!email.trim() && !!password
    : mode === 'signup'
      ? !!email.trim() && !!password && !!confirmation
      : !!resetLink.trim() && !!password && !!confirmation;

  return (
    // Mismo marco que el resto de las pantallas de acceso (auth-layout.tsx): marca
    // arriba, ancho fijo y `<main>`. La marca ya nombra la app, así que el título
    // de la tarjeta dice qué se hace en ella.
    <AuthLayout width="md">
      <Card className="w-full shadow-md">
        <CardHeader className="flex-row items-start gap-3 pb-4">
          <div className="flex flex-1 flex-col gap-1">
            <CardTitle role="heading" aria-level={1}>
              {mode === 'reset' ? 'Elige una contraseña nueva' : `Accede a ${APP_NAME}`}
            </CardTitle>
            <p className="text-sm text-muted-foreground">
              {mode === 'reset' ? 'Usa el enlace que te compartió la persona propietaria de tu espacio.' : 'Accede a tus espacios desde cualquier equipo.'}
            </p>
          </div>
          <ThemeToggle />
        </CardHeader>
        <CardContent className="flex flex-col gap-5">
          {mode !== 'reset' && (
            <Tabs value={mode} onValueChange={(value) => changeMode(value as Mode)}>
              <TabsList className="grid w-full grid-cols-2">
                <TabsTrigger value="signin">Iniciar sesión</TabsTrigger>
                <TabsTrigger value="signup">Crear cuenta</TabsTrigger>
              </TabsList>
            </Tabs>
          )}
          {hasInvitation && mode !== 'reset' && (
            <div className="flex flex-col items-start gap-2 rounded-lg border border-border bg-muted p-3">
              <p className="text-sm text-foreground">Tienes una invitación a un espacio. Si todavía no tienes cuenta, créala desde la invitación.</p>
              <Button type="button" size="sm" variant="outline" onClick={() => router.push('/accept-invitation')}>Abrir la invitación</Button>
            </div>
          )}
          {mode === 'reset' && (
            <div className="space-y-2 rounded-lg border border-border bg-muted p-3 text-sm text-muted-foreground">
              <p>La persona propietaria de tu espacio puede generar un enlace para que elijas una contraseña nueva. Sirve una vez y vence en 24 horas.</p>
              <p>Al cambiarla se cierra la sesión en tus otros equipos.</p>
            </div>
          )}
          <form onSubmit={submit} noValidate className="flex flex-col gap-4">
            {mode === 'reset' ? (
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="identity-reset-link">Enlace para restablecer</Label>
                <Input id="identity-reset-link" autoComplete="off" value={resetLink} onChange={(event) => setResetLink(event.target.value)} />
              </div>
            ) : (
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="identity-email">Correo</Label>
                <Input id="identity-email" type="email" autoComplete="email" value={email} onChange={(event) => setEmail(event.target.value)} />
              </div>
            )}
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="identity-password">{mode === 'reset' ? 'Contraseña nueva' : 'Contraseña'}</Label>
              <Input id="identity-password" type="password" autoComplete={mode === 'signin' ? 'current-password' : 'new-password'} value={password} onChange={(event) => setPassword(event.target.value)} />
              {mode !== 'signin' && <p className="text-xs text-muted-foreground">Usa al menos {MIN_PASSWORD_LENGTH} caracteres.</p>}
            </div>
            {mode !== 'signin' && (
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="identity-confirmation">Confirma la contraseña</Label>
                <Input id="identity-confirmation" type="password" autoComplete="new-password" value={confirmation} onChange={(event) => setConfirmation(event.target.value)} />
              </div>
            )}
            {mode === 'signup' && <p className="text-xs text-muted-foreground">Usa tu cuenta de Gmail o el correo de tu empresa.</p>}
            {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
            {accountExists && (
              // Cambia a iniciar sesión con el mismo correo; la contraseña se vuelve a escribir.
              <Button type="button" variant="outline" onClick={() => changeMode('signin')}>Iniciar sesión</Button>
            )}
            {mode === 'signin' && (
              <div className="flex items-center gap-2">
                <Checkbox id="identity-remember" checked={remember} onCheckedChange={(value) => setRemember(value === true)} />
                <Label htmlFor="identity-remember" className="text-sm font-normal">Mantener la sesión iniciada</Label>
              </div>
            )}
            {mode === 'signin' && (
              <button type="button" onClick={() => changeMode('reset')} className="self-start text-sm text-muted-foreground underline underline-offset-4 hover:text-foreground">
                ¿Olvidaste tu contraseña?
              </button>
            )}
            <Button type="submit" disabled={busy || !canSubmit} className="bg-gradient-to-b from-primary to-primary/90 shadow-sm hover:shadow-md">
              {busy ? 'Procesando…' : mode === 'signin' ? 'Iniciar sesión' : mode === 'signup' ? 'Crear cuenta' : 'Guardar contraseña'}
            </Button>
            {mode === 'reset' && (
              <Button type="button" variant="ghost" disabled={busy} onClick={() => changeMode('signin')}>Volver a iniciar sesión</Button>
            )}
          </form>
        </CardContent>
      </Card>
    </AuthLayout>
  );
}
