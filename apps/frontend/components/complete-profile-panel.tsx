'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { authClient } from '../lib/auth-client';
import { useActiveOrganization } from '../hooks/use-active-organization';
import { useUsernameAvailability } from '../hooks/use-username-availability';
import { useCreateOrganizationAndActivate } from '../hooks/use-complete-org-setup';
import { api } from '../lib/api-client';
import { Button } from './ui/button';
import { AuthLayout, AuthSkeleton } from './auth-layout';
import { Input } from './ui/input';
import { Label } from './ui/label';
import { Card, CardContent, CardHeader, CardTitle } from './ui/card';

const MIN_PASSWORD_LENGTH = 8;

/**
 * Primer login real por Google (ver login-panel.tsx, `callbackURL:
 * '/complete-profile'`) — todavía no tiene contraseña de la app ni
 * organización. Si ya completó esto antes (pertenece a alguna organización,
 * activa o no), esta pantalla redirige sola a "/" sin pedir nada de nuevo
 * (pedido del usuario: "cuando ya es un usuario creado no es necesario").
 */
export function CompleteProfilePanel() {
  const router = useRouter();
  const { data: session, isPending: isSessionPending } = authClient.useSession();
  const { organizations, isLoading: isOrgPending } = useActiveOrganization();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [organizationName, setOrganizationName] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const { status: usernameStatus } = useUsernameAvailability(username);
  const { createAndActivate } = useCreateOrganizationAndActivate();

  const shouldRedirectToLogin = !isSessionPending && !session;
  // OJO: mirar solo la organización ACTIVA acá (como se hacía antes) es el
  // mismo bug que ya se había encontrado y corregido en OrganizationGuard
  // (ver su comentario) — Better Auth no marca ninguna organización activa
  // en una sesión recién creada, así que alguien que YA tenía cuenta y
  // vuelve a entrar por Google (bug real reportado: lo mandaba a completar
  // perfil de nuevo en vez de a su panel) parecía "sin organización" aunque
  // sí pertenecía a una. Hay que mirar la lista completa, igual que hace
  // OrganizationGuard — si tiene 1+, redirige a "/" y esa pantalla decide
  // sola si la activa automáticamente o le pide elegir entre varias.
  const shouldRedirectHome = !isOrgPending && organizations.length > 0;

  // Navegar durante el render (en vez de en un efecto) dispara "Cannot update
  // a component while rendering a different component" — inofensivo como
  // warning en la mayoría de los casos, pero bajo el timing real de un login
  // por Google (sesión recién creada, query de organización todavía en
  // vuelo) React lo escaló a una excepción real que tumbaba toda la pantalla.
  useEffect(() => {
    if (shouldRedirectToLogin) router.replace('/login');
  }, [shouldRedirectToLogin, router]);

  useEffect(() => {
    if (shouldRedirectHome) {
      // Esta pantalla solo se llega vía el callbackURL de Google — si ya hay
      // organización activa, es una cuenta de Google que ya se había
      // registrado antes iniciando sesión de nuevo, no alguien completando
      // su perfil por primera vez.
      toast.info('Ya tenías una cuenta con ese Google. Te llevamos a tu organización.');
      router.replace('/');
    }
  }, [shouldRedirectHome, router]);

  if (isSessionPending || isOrgPending || shouldRedirectToLogin || shouldRedirectHome) {
    return (
      <AuthSkeleton width="md" height="h-64" />
    );
  }

  const passwordsMatch = password.length > 0 && password === confirmPassword;
  const canSubmit =
    usernameStatus === 'available' &&
    password.length >= MIN_PASSWORD_LENGTH &&
    passwordsMatch &&
    organizationName.trim().length > 0;

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (!canSubmit || isSubmitting) return;

    setIsSubmitting(true);
    try {
      await api.post('/auth-extra/set-password', { newPassword: password });
      const { error: updateError } = await authClient.updateUser({ username, displayUsername: username });
      if (updateError) {
        toast.error(updateError.message ?? 'No se pudo guardar el nombre de usuario.');
        return;
      }
      const result = await createAndActivate(organizationName.trim());
      if ('error' in result) {
        toast.error(result.error);
        return;
      }
      router.replace('/');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'No se pudo completar el perfil.');
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <AuthLayout width="sm">
      <Card className="w-full shadow-md">
        <CardHeader className="pb-3 pt-5">
          <CardTitle role="heading" aria-level={1} className="text-base">Completa tu perfil</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-3 pt-0">
          <form onSubmit={handleSubmit} className="flex flex-col gap-3">
            <div className="flex flex-col gap-1">
              <Label htmlFor="complete-username">Nombre de usuario</Label>
              <Input
                id="complete-username"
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
            <div className="grid grid-cols-2 gap-3">
              <div className="flex flex-col gap-1">
                <Label htmlFor="complete-password">Contraseña</Label>
                <Input
                  id="complete-password"
                  type="password"
                  autoComplete="new-password"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  required
                />
              </div>
              <div className="flex flex-col gap-1">
                <Label htmlFor="complete-confirm-password">Confirmar</Label>
                <Input
                  id="complete-confirm-password"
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
              <Label htmlFor="complete-org-name">Nombre de la organización</Label>
              <Input
                id="complete-org-name"
                placeholder="Mi empresa"
                value={organizationName}
                onChange={(event) => setOrganizationName(event.target.value)}
                required
              />
            </div>
            <Button type="submit" disabled={!canSubmit || isSubmitting}>
              {isSubmitting ? 'Guardando…' : 'Terminar'}
            </Button>
          </form>

          <p className="text-center text-xs text-muted-foreground">
            ¿Te invitaron a una organización? Usa el enlace de tu correo en vez de este formulario.
          </p>
        </CardContent>
      </Card>
    </AuthLayout>
  );
}
