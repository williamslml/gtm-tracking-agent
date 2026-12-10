'use client';

import { useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { toast } from 'sonner';
import { authClient } from '../lib/auth-client';
import { APP_NAME } from '../lib/app-name';
import { Button } from './ui/button';
import { AuthLayout } from './auth-layout';
import { Input } from './ui/input';
import { Label } from './ui/label';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from './ui/card';

const MIN_PASSWORD_LENGTH = 8;

/** Sin `?token=` en la URL: pedir el email para mandar el link (ver login-panel.tsx, "¿Olvidaste tu contraseña?"). */
function RequestResetForm() {
  const [email, setEmail] = useState('');
  const [sent, setSent] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (!email.trim() || isSubmitting) return;
    setIsSubmitting(true);
    const { error } = await authClient.requestPasswordReset({ email: email.trim(), redirectTo: '/reset-password' });
    setIsSubmitting(false);
    if (error) {
      toast.error(error.message ?? 'No se pudo enviar el correo de recuperación.');
      return;
    }
    setSent(true);
  }

  if (sent) {
    return (
      <p className="text-sm text-muted-foreground">
        Si existe una cuenta con ese correo, te enviamos un enlace para elegir una contraseña nueva.
      </p>
    );
  }

  return (
    <form onSubmit={handleSubmit} className="flex flex-col gap-4">
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="reset-email">Correo</Label>
        <Input
          id="reset-email"
          type="email"
          autoComplete="email"
          placeholder="correo@ejemplo.com"
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          required
        />
      </div>
      <Button type="submit" disabled={isSubmitting || !email.trim()}>
        {isSubmitting ? 'Enviando…' : 'Enviar enlace de recuperación'}
      </Button>
    </form>
  );
}

/** Con `?token=` en la URL (el link del email) — elegir la contraseña nueva. */
function NewPasswordForm({ token, onTokenInvalid }: { token: string; onTokenInvalid: () => void }) {
  const router = useRouter();
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const passwordsMatch = password.length > 0 && password === confirmPassword;
  const canSubmit = password.length >= MIN_PASSWORD_LENGTH && passwordsMatch;

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (!canSubmit || isSubmitting) return;
    setIsSubmitting(true);
    const { error } = await authClient.resetPassword({ newPassword: password, token });
    setIsSubmitting(false);
    if (error) {
      // Nunca dejar "pide uno nuevo" como puro texto — el botón de abajo
      // lleva directo al formulario que lo pide, en la misma pantalla.
      toast.error(error.message ?? 'El enlace venció o ya se usó. Pide uno nuevo.');
      onTokenInvalid();
      return;
    }
    toast.success('Se actualizó tu contraseña. Ya puedes iniciar sesión.');
    router.replace('/login');
  }

  return (
    <form onSubmit={handleSubmit} className="flex flex-col gap-4">
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="reset-new-password">Contraseña nueva</Label>
        <Input
          id="reset-new-password"
          type="password"
          autoComplete="new-password"
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          required
        />
        {password.length > 0 && password.length < MIN_PASSWORD_LENGTH && (
          <p className="text-xs text-destructive">Mínimo {MIN_PASSWORD_LENGTH} caracteres</p>
        )}
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="reset-confirm-password">Confirmar contraseña</Label>
        <Input
          id="reset-confirm-password"
          type="password"
          autoComplete="new-password"
          value={confirmPassword}
          onChange={(event) => setConfirmPassword(event.target.value)}
          required
        />
        {confirmPassword.length > 0 && !passwordsMatch && (
          <p className="text-xs text-destructive">Las contraseñas no coinciden.</p>
        )}
      </div>
      <Button type="submit" disabled={!canSubmit || isSubmitting}>
        {isSubmitting ? 'Guardando…' : 'Cambiar contraseña'}
      </Button>
    </form>
  );
}

export function ResetPasswordPanel() {
  const searchParams = useSearchParams();
  const token = searchParams.get('token');
  const [tokenInvalid, setTokenInvalid] = useState(false);
  const showRequestForm = !token || tokenInvalid;

  return (
    <AuthLayout width="sm">
      <Card className="w-full shadow-md">
        <CardHeader>
          <CardTitle role="heading" aria-level={1}>Recuperar tu contraseña de {APP_NAME}</CardTitle>
          <CardDescription>
            {tokenInvalid
              ? 'Ese enlace ya no sirve. Pide uno nuevo aquí abajo.'
              : token
                ? 'Elige una contraseña nueva.'
                : 'Te enviamos un enlace por correo para elegir una contraseña nueva.'}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {showRequestForm ? (
            <RequestResetForm />
          ) : (
            <NewPasswordForm token={token!} onTokenInvalid={() => setTokenInvalid(true)} />
          )}
        </CardContent>
      </Card>
    </AuthLayout>
  );
}
