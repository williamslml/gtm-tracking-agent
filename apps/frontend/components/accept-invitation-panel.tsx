'use client';

import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { clearSessionData, resetScopedData } from '../lib/session-data';
import { useRouter, useSearchParams } from 'next/navigation';
import { toast } from 'sonner';
import { authClient } from '../lib/auth-client';
import { useUsernameAvailability } from '../hooks/use-username-availability';
import { APP_NAME } from '../lib/app-name';
import { Button } from './ui/button';
import { AuthLayout, AuthSkeleton } from './auth-layout';
import { Input } from './ui/input';
import { Label } from './ui/label';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from './ui/card';

const MIN_PASSWORD_LENGTH = 8;

/**
 * Aceptar una invitación a una organización (link del email que manda
 * `sendInvitationEmail`, ver src/auth/auth.ts). `organization.getInvitation`/
 * `acceptInvitation` de better-auth EXIGEN sesión ya iniciada con el mismo
 * email de la invitación (no hay forma de "previsualizar" la invitación
 * antes de tener cuenta) — a diferencia de lo planeado originalmente, no se
 * puede mostrar "te invitaron a {organización}" de entrada ni fijar el
 * email de solo lectura.
 *
 * Un usuario PUEDE pertenecer a varias organizaciones (member es
 * muchos-a-muchos) — si quien abre el link YA tiene sesión iniciada (en
 * cualquier organización), se intenta aceptar directo con esa sesión, sin
 * pedirle credenciales de nuevo. Si esa sesión es de otro correo (no el que
 * recibió la invitación), se lo explica en vez de mandarlo a un formulario
 * de registro que iba a fallar sin explicación clara.
 */
export function AcceptInvitationPanel() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const searchParams = useSearchParams();
  const invitationId = searchParams.get('id');
  const { data: session, isPending: isSessionPending } = authClient.useSession();

  // `message` nulo: la invitación es para otro correo. Con texto: falló por otra razón (vencida, ya usada, red).
  const [acceptFailure, setAcceptFailure] = useState<{ email: string; message: string | null } | null>(null);
  const [hasAccount, setHasAccount] = useState(false);
  const [email, setEmail] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const { status: usernameStatus } = useUsernameAvailability(username);
  const attemptedForSession = useRef<string | null>(null);
  // Mientras el formulario crea la cuenta o inicia sesión, la sesión nueva no
  // debe disparar una segunda aceptación desde el efecto de abajo.
  const acceptingFromForm = useRef(false);

  async function acceptAndRedirect(): Promise<{ failure?: { message: string | null } }> {
    const { data, error } = await authClient.organization.acceptInvitation({ invitationId: invitationId! });
    if (error || !data) {
      const isOtherRecipient = !error?.code || error.code.includes('RECIPIENT');
      return { failure: { message: isOtherRecipient ? null : (error?.message ?? null) } };
    }
    await authClient.organization.setActive({ organizationId: data.invitation.organizationId });
    // Lo consultado era de la organización anterior.
    await resetScopedData(queryClient);
    router.replace('/');
    return {};
  }

  // Ya con sesión: intentar aceptar directo, una sola vez por invitación —
  // nunca le pedimos contraseña de nuevo a alguien que ya está logueado.
  useEffect(() => {
    if (!invitationId || isSessionPending || !session || attemptedForSession.current === session.user.id) return;
    attemptedForSession.current = session.user.id;
    if (acceptingFromForm.current) return;
    void (async () => {
      const result = await acceptAndRedirect();
      if (result.failure) {
        // No sabemos el correo real de la invitación (better-auth no lo
        // expone sin sesión que ya coincida) — se le explica con el correo
        // de SU sesión actual, para que entienda qué cuenta está usando.
        setAcceptFailure({ email: session.user.email, message: result.failure.message });
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [invitationId, isSessionPending, session]);

  async function handleSignOutAndRetry() {
    await authClient.signOut();
    clearSessionData(queryClient);
    setAcceptFailure(null);
  }

  if (!invitationId) {
    return (
      <AuthLayout width="md">
        <Card className="w-full shadow-md">
          <CardHeader>
            <CardTitle role="heading" aria-level={1}>El enlace de invitación no es válido</CardTitle>
            <CardDescription>
              Este enlace no trae ninguna invitación. Pídele a quien te invitó que te lo envíe de nuevo.
            </CardDescription>
          </CardHeader>
        </Card>
      </AuthLayout>
    );
  }

  if (isSessionPending || (session && !acceptFailure)) {
    return (
      <AuthSkeleton width="md" height="h-40" />
    );
  }

  if (acceptFailure) {
    return (
      <AuthLayout width="md">
        <Card className="w-full shadow-md">
          <CardHeader className="gap-1">
            <CardTitle role="heading" aria-level={1} className="text-base">
              {acceptFailure.message ? 'No se pudo aceptar la invitación' : 'Esta invitación no es para tu cuenta actual'}
            </CardTitle>
            <CardDescription>
              {acceptFailure.message ? (
                <>
                  {acceptFailure.message} Estás conectado como <strong>{acceptFailure.email}</strong>. Si la invitación
                  es para otro correo, cierra sesión e inténtalo nuevamente con ese.
                </>
              ) : (
                <>
                  Estás conectado como <strong>{acceptFailure.email}</strong>, y esta invitación es para otro correo.
                  Cierra sesión e inténtalo nuevamente con el correo al que te llegó el enlace.
                </>
              )}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Button onClick={handleSignOutAndRetry}>Cerrar sesión y continuar</Button>
          </CardContent>
        </Card>
      </AuthLayout>
    );
  }

  async function handleSignUp(event: React.FormEvent) {
    event.preventDefault();
    if (
      isSubmitting ||
      usernameStatus !== 'available' ||
      password.length < MIN_PASSWORD_LENGTH ||
      password !== confirmPassword
    )
      return;

    setIsSubmitting(true);
    acceptingFromForm.current = true;
    const { error } = await authClient.signUp.email({ email: email.trim(), password, username, name: username });
    if (error) {
      acceptingFromForm.current = false;
      setIsSubmitting(false);
      if (error.code === 'USER_ALREADY_EXISTS') {
        setHasAccount(true);
        toast.info('Ya existe una cuenta con ese correo. Inicia sesión para aceptar.');
        return;
      }
      toast.error(error.message ?? 'No se pudo crear la cuenta.');
      return;
    }
    await finishFromForm();
  }

  /** Acepta con la sesión que se acaba de abrir; si falla, lo explica en pantalla con forma de salir. */
  async function finishFromForm() {
    const result = await acceptAndRedirect();
    acceptingFromForm.current = false;
    setIsSubmitting(false);
    if (result.failure) setAcceptFailure({ email: email.trim(), message: result.failure.message });
  }

  async function handleSignIn(event: React.FormEvent) {
    event.preventDefault();
    if (isSubmitting) return;
    setIsSubmitting(true);
    acceptingFromForm.current = true;
    const { error } = await authClient.signIn.email({ email: email.trim(), password });
    if (error) {
      acceptingFromForm.current = false;
      setIsSubmitting(false);
      toast.error(error.message ?? 'No se pudo iniciar sesión.');
      return;
    }
    await finishFromForm();
  }

  const canSubmitSignUp =
    usernameStatus === 'available' &&
    password.length >= MIN_PASSWORD_LENGTH &&
    password === confirmPassword &&
    email.trim().length > 0;

  return (
    <AuthLayout width="md">
      <Card className="w-full shadow-md">
        <CardHeader className="gap-1 pb-2 pt-6">
          <CardTitle role="heading" aria-level={1} className="text-base">Unirte a una organización en {APP_NAME}</CardTitle>
          <CardDescription>
            {hasAccount
              ? 'Ya tienes cuenta con ese correo. Inicia sesión para aceptar la invitación.'
              : 'Usa el mismo correo al que te llegó el enlace de invitación.'}
          </CardDescription>
        </CardHeader>
        <CardContent className="pt-2">
          {hasAccount ? (
            <form onSubmit={handleSignIn} className="flex flex-col gap-4">
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="invite-signin-email">Correo</Label>
                <Input
                  id="invite-signin-email"
                  type="email"
                  autoComplete="email"
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  required
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="invite-signin-password">Contraseña</Label>
                <Input
                  id="invite-signin-password"
                  type="password"
                  autoComplete="current-password"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  required
                />
              </div>
              <Button type="submit" disabled={isSubmitting || !email.trim() || !password}>
                {isSubmitting ? 'Iniciando sesión…' : 'Iniciar sesión y unirme'}
              </Button>
            </form>
          ) : (
            <form onSubmit={handleSignUp} className="flex flex-col gap-4">
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="invite-email">Correo</Label>
                <Input
                  id="invite-email"
                  type="email"
                  autoComplete="email"
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  required
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="invite-username">Nombre de usuario</Label>
                <Input
                  id="invite-username"
                  autoComplete="username"
                  placeholder="tu_usuario"
                  value={username}
                  onChange={(event) => setUsername(event.target.value)}
                  required
                />
                {usernameStatus !== 'idle' && (
                  <p
                    className={
                      usernameStatus === 'available'
                        ? 'text-xs text-success'
                        : usernameStatus === 'taken' || usernameStatus === 'invalid'
                          ? 'text-xs text-destructive'
                          : 'text-xs text-muted-foreground'
                    }
                  >
                    {usernameStatus === 'checking' && 'Revisando…'}
                    {usernameStatus === 'available' && 'Disponible ✓'}
                    {usernameStatus === 'taken' && 'Ya está en uso'}
                    {usernameStatus === 'invalid' && 'Mínimo 3 caracteres, solo letras/números/guión bajo/punto'}
                  </p>
                )}
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="invite-password">Contraseña</Label>
                <Input
                  id="invite-password"
                  type="password"
                  autoComplete="new-password"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  required
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="invite-confirm-password">Confirmar contraseña</Label>
                <Input
                  id="invite-confirm-password"
                  type="password"
                  autoComplete="new-password"
                  value={confirmPassword}
                  onChange={(event) => setConfirmPassword(event.target.value)}
                  required
                />
                {confirmPassword.length > 0 && password !== confirmPassword && (
                  <p className="text-xs text-destructive">Las contraseñas no coinciden.</p>
                )}
              </div>
              <Button type="submit" disabled={!canSubmitSignUp || isSubmitting}>
                {isSubmitting ? 'Uniéndome…' : 'Crear cuenta y unirme'}
              </Button>
            </form>
          )}
        </CardContent>
      </Card>
    </AuthLayout>
  );
}
