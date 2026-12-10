'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { authClient } from '../lib/auth-client';
import { useUsernameAvailability } from '../hooks/use-username-availability';
import { useCreateOrganizationAndActivate } from '../hooks/use-complete-org-setup';
import { api } from '../lib/api-client';
import { Button } from './ui/button';
import { Checkbox } from './ui/checkbox';
import { Input } from './ui/input';
import { Label } from './ui/label';
import { GoogleIcon } from './ui/google-icon';
import { Card, CardContent } from './ui/card';
import { AuthLayout, AuthSkeleton } from './auth-layout';
import { Tabs, TabsList, TabsTrigger } from './ui/tabs';
import { DesktopLoginPanel } from './desktop-login-panel';

const MIN_PASSWORD_LENGTH = 8;

const USERNAME_STATUS_TEXT: Record<string, string> = {
  checking: 'Revisando…',
  available: 'Disponible ✓',
  taken: 'Ya está en uso',
  invalid: 'Mínimo 3 caracteres, solo letras/números/guión bajo/punto',
};

/**
 * Nombre de usuario con validación EN TIEMPO REAL — nunca recién al tocar el
 * botón de crear (pedido explícito del usuario), ver useUsernameAvailability.
 */
function UsernameField({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const { status } = useUsernameAvailability(value);
  return (
    <div className="flex flex-col gap-1">
      <Label htmlFor="username">Nombre de usuario</Label>
      <Input
        id="username"
        autoComplete="username"
        placeholder="tu_usuario"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        required
      />
      {status !== 'idle' && (
        <p
          className={
            status === 'available'
              ? 'text-xs text-success'
              : status === 'taken' || status === 'invalid'
                ? 'text-xs text-destructive'
                : 'text-xs text-muted-foreground'
          }
        >
          {USERNAME_STATUS_TEXT[status]}
        </p>
      )}
    </div>
  );
}

function GoogleButton({ onClick }: { onClick: () => void }) {
  return (
    <Button type="button" variant="outline" onClick={onClick} className="gap-2">
      <GoogleIcon className="h-4 w-4" />
      Continuar con Google
    </Button>
  );
}

function Divider() {
  return (
    <div className="flex items-center gap-2 text-xs text-muted-foreground">
      <div className="h-px flex-1 bg-border" />
      <span>o</span>
      <div className="h-px flex-1 bg-border" />
    </div>
  );
}

/** Iniciar sesión con correo O nombre de usuario, en el mismo campo — se infiere por si tiene "@". */
function SignInForm({
  googleEnabled,
  onGoogleSignIn,
  initialIdentifier = '',
}: {
  googleEnabled: boolean;
  onGoogleSignIn: () => void;
  initialIdentifier?: string;
}) {
  const router = useRouter();
  const [identifier, setIdentifier] = useState(initialIdentifier);
  const [password, setPassword] = useState('');
  const [rememberMe, setRememberMe] = useState(true);
  const [isSubmitting, setIsSubmitting] = useState(false);

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (!identifier.trim() || !password || isSubmitting) return;

    setIsSubmitting(true);
    const trimmed = identifier.trim();
    // La duración real de la sesión la define el backend (better-auth,
    // `session.expiresIn`) — acá solo se decide si el navegador la conserva
    // entre sesiones (cookie persistente) o la descarta al cerrarse.
    const { error } = trimmed.includes('@')
      ? await authClient.signIn.email({ email: trimmed, password, rememberMe })
      : await authClient.signIn.username({ username: trimmed, password, rememberMe });
    setIsSubmitting(false);

    if (error) {
      toast.error(error.message ?? 'No se pudo iniciar sesión.');
      return;
    }
    router.replace('/');
  }

  return (
    <form onSubmit={handleSubmit} className="flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        <Label htmlFor="signin-identifier">Correo o nombre de usuario</Label>
        <Input
          id="signin-identifier"
          autoComplete="username"
          placeholder="correo@ejemplo.com o tu_usuario"
          value={identifier}
          onChange={(event) => setIdentifier(event.target.value)}
          required
        />
      </div>
      <div className="flex flex-col gap-1">
        <div className="flex items-center justify-between">
          <Label htmlFor="signin-password">Contraseña</Label>
          <Link href="/reset-password" className="text-xs text-muted-foreground underline hover:text-foreground">
            ¿Olvidaste tu contraseña?
          </Link>
        </div>
        <Input
          id="signin-password"
          type="password"
          autoComplete="current-password"
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          required
        />
      </div>
      <div className="flex items-center gap-2">
        <Checkbox
          id="signin-remember-me"
          checked={rememberMe}
          onCheckedChange={(checked) => setRememberMe(checked === true)}
        />
        <Label htmlFor="signin-remember-me" className="text-sm font-normal text-muted-foreground">
          Mantener la sesión iniciada en este equipo
        </Label>
      </div>
      <Button type="submit" disabled={isSubmitting || !identifier.trim() || !password}>
        {isSubmitting ? 'Iniciando sesión…' : 'Iniciar sesión'}
      </Button>
      {googleEnabled && (
        <>
          <Divider />
          <GoogleButton onClick={onGoogleSignIn} />
        </>
      )}
    </form>
  );
}

/**
 * Registrarme — siempre crea una organización nueva. Aceptar una invitación
 * nunca pasa por acá: better-auth exige el id exacto de la invitación, que
 * solo viene en el link del email (/accept-invitation?id=...) — no hay forma
 * de "aceptar una invitación" tipeando el correo a mano en este formulario.
 */
function SignUpForm({
  googleEnabled,
  onGoogleSignIn,
  onUserAlreadyExists,
}: {
  googleEnabled: boolean;
  onGoogleSignIn: () => void;
  onUserAlreadyExists: (email: string) => void;
}) {
  const router = useRouter();
  const [email, setEmail] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [organizationName, setOrganizationName] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const { status: usernameStatus } = useUsernameAvailability(username);
  const { createAndActivate } = useCreateOrganizationAndActivate();
  // La cuenta ya existe y solo falta la organización: reintentar no vuelve a
  // registrarla (fallaría por cuenta repetida) ni exige un usuario disponible.
  const [accountCreated, setAccountCreated] = useState(false);

  const passwordsMatch = password.length > 0 && password === confirmPassword;
  const canSubmit = accountCreated
    ? organizationName.trim().length > 0
    : email.trim().length > 0 &&
    usernameStatus === 'available' &&
    password.length >= MIN_PASSWORD_LENGTH &&
    passwordsMatch &&
    organizationName.trim().length > 0;

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (!canSubmit || isSubmitting) return;

    setIsSubmitting(true);
    const { error: signUpError } = accountCreated
      ? { error: null }
      : await authClient.signUp.email({
          email: email.trim(),
          password,
          username,
          name: username,
        });
    if (signUpError) {
      setIsSubmitting(false);
      if (signUpError.code === 'USER_ALREADY_EXISTS') {
        onUserAlreadyExists(email.trim());
        return;
      }
      toast.error(signUpError.message ?? 'No se pudo crear la cuenta.');
      return;
    }

    const result = await createAndActivate(organizationName.trim());
    setIsSubmitting(false);
    if ('error' in result) {
      // Antes se mandaba a completar el perfil, que volvía a pedir usuario y
      // contraseña ya creados y no dejaba avanzar.
      setAccountCreated(true);
      toast.error('La cuenta se creó, pero no la organización. Haz clic en «Crear organización» para intentarlo nuevamente.');
      return;
    }
    router.replace('/');
  }

  return (
    <div className="flex flex-col gap-3">
      <form onSubmit={handleSubmit} className="flex flex-col gap-3">
        <div className="flex flex-col gap-1">
          <Label htmlFor="signup-email">Correo</Label>
          <Input
            id="signup-email"
            type="email"
            autoComplete="email"
            placeholder="correo@ejemplo.com"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            required
          />
        </div>
        <UsernameField value={username} onChange={setUsername} />
        <div className="grid grid-cols-2 gap-3">
          <div className="flex flex-col gap-1">
            <Label htmlFor="signup-password">Contraseña</Label>
            <Input
              id="signup-password"
              type="password"
              autoComplete="new-password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              required
            />
          </div>
          <div className="flex flex-col gap-1">
            <Label htmlFor="signup-confirm-password">Confirmar</Label>
            <Input
              id="signup-confirm-password"
              type="password"
              autoComplete="new-password"
              value={confirmPassword}
              onChange={(event) => setConfirmPassword(event.target.value)}
              required
            />
          </div>
          {password.length > 0 && password.length < MIN_PASSWORD_LENGTH && (
            <p className="col-span-2 -mt-1 text-xs text-destructive">Mínimo {MIN_PASSWORD_LENGTH} caracteres</p>
          )}
          {confirmPassword.length > 0 && !passwordsMatch && (
            <p className="col-span-2 -mt-1 text-xs text-destructive">Las contraseñas no coinciden.</p>
          )}
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor="signup-org-name">Nombre de la organización</Label>
          <Input
            id="signup-org-name"
            placeholder="Mi empresa"
            value={organizationName}
            onChange={(event) => setOrganizationName(event.target.value)}
            required
          />
        </div>
        <Button type="submit" disabled={!canSubmit || isSubmitting}>
          {isSubmitting ? 'Creando cuenta…' : accountCreated ? 'Crear organización' : 'Crear cuenta'}
        </Button>
      </form>

      <p className="text-center text-xs text-muted-foreground">
        ¿Te invitaron a una organización? Usa el enlace de tu correo en vez de este formulario.
      </p>

      {googleEnabled && (
        <>
          <Divider />
          <GoogleButton onClick={onGoogleSignIn} />
        </>
      )}
    </div>
  );
}

function LegacyLoginPanel() {
  const router = useRouter();
  const { data: session, isPending: isSessionPending } = authClient.useSession();
  const [mode, setMode] = useState<'signin' | 'signup'>('signin');
  const [googleEnabled, setGoogleEnabled] = useState(false);
  const [prefillIdentifier, setPrefillIdentifier] = useState('');

  useEffect(() => {
    api
      .get<{ google: boolean }>('/config/auth-providers')
      .then((config) => setGoogleEnabled(config.google))
      .catch(() => setGoogleEnabled(false));
  }, []);

  // "Estuve logueado, no cerré sesión, fui a /login y me abrió el login de
  // nuevo" (bug real reportado) — sin este chequeo, /login nunca miraba si
  // ya había una sesión. AppShell excluye /login de AuthGuard a propósito
  // (para que alguien SIN sesión pueda verlo), así que el redirect de vuelta
  // tiene que vivir acá. No hace falta mirar la organización activa —
  // OrganizationGuard, ya del otro lado del redirect a "/", resuelve sola
  // auto-selección/selector/complete-profile según corresponda.
  const shouldRedirectHome = !isSessionPending && Boolean(session);
  useEffect(() => {
    if (shouldRedirectHome) router.replace('/');
  }, [shouldRedirectHome, router]);

  if (isSessionPending || shouldRedirectHome) {
    return (
      <AuthSkeleton />
    );
  }

  function handleUserAlreadyExists(email: string) {
    setPrefillIdentifier(email);
    setMode('signin');
    toast.info('Ya existe una cuenta con ese correo. Inicia sesión para continuar.');
  }

  async function handleGoogleSignIn() {
    // Primer login por Google va a /complete-profile, no a "/" — ahí se
    // completa nombre de usuario/contraseña/organización si hace falta (ver
    // apps/frontend/app/complete-profile). Si ya lo completó antes, esa
    // página redirige sola a "/".
    const { error } = await authClient.signIn.social({ provider: 'google', callbackURL: '/complete-profile' });
    if (error) {
      toast.error(error.message ?? 'No se pudo iniciar sesión con Google.');
    }
  }

  return (
    <AuthLayout>
      <Card className="w-full shadow-md">
        <h1 className="sr-only">{mode === 'signin' ? 'Iniciar sesión' : 'Registrarme'}</h1>
        <CardContent className="flex flex-col gap-4 p-6">
          <Tabs value={mode} onValueChange={(value) => setMode(value as 'signin' | 'signup')}>
            <TabsList className="grid w-full grid-cols-2">
              <TabsTrigger value="signin">Iniciar sesión</TabsTrigger>
              <TabsTrigger value="signup">Registrarme</TabsTrigger>
            </TabsList>
          </Tabs>

          {mode === 'signin' ? (
            <SignInForm
              googleEnabled={googleEnabled}
              onGoogleSignIn={handleGoogleSignIn}
              initialIdentifier={prefillIdentifier}
            />
          ) : (
            <SignUpForm
              googleEnabled={googleEnabled}
              onGoogleSignIn={handleGoogleSignIn}
              onUserAlreadyExists={handleUserAlreadyExists}
            />
          )}
        </CardContent>
      </Card>
    </AuthLayout>
  );
}

export function LoginPanel() {
  const [isDesktop, setIsDesktop] = useState<boolean | null>(null);
  useEffect(() => setIsDesktop(window.desktopBridge?.isDesktop === true), []);
  if (isDesktop === null) return <AuthSkeleton width="md" />;
  return isDesktop ? <DesktopLoginPanel /> : <LegacyLoginPanel />;
}
