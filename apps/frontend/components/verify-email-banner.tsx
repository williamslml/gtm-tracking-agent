'use client';

import { useState } from 'react';
import { toast } from 'sonner';
import { authClient } from '../lib/auth-client';
import { Button } from './ui/button';

/**
 * Cuenta creada por email+contraseña sin confirmar el correo se borra a los
 * 7 días (`UNVERIFIED_ACCOUNT_RETENTION_DAYS`,
 * src/auth/unverified-account-cleanup.ts) — mismo criterio que
 * `minPasswordLength` de emailAndPassword: es un número chico y estable, se
 * duplica acá en vez de armar un endpoint solo para exponer una constante.
 * Una cuenta que entró por Google nunca ve este banner: llega con
 * `emailVerified: true` desde el proveedor.
 */
const RETENTION_DAYS = 7;
const MS_PER_DAY = 24 * 60 * 60 * 1000;

export function VerifyEmailBanner() {
  const { data: session } = authClient.useSession();
  const [isResending, setIsResending] = useState(false);

  if (!session || session.user.emailVerified) return null;

  const elapsedDays = (Date.now() - new Date(session.user.createdAt).getTime()) / MS_PER_DAY;
  const daysRemaining = Math.max(0, Math.ceil(RETENTION_DAYS - elapsedDays));

  async function handleResend() {
    setIsResending(true);
    const { error } = await authClient.sendVerificationEmail({ email: session!.user.email, callbackURL: '/' });
    setIsResending(false);
    if (error) {
      toast.error(error.message ?? 'No se pudo reenviar el correo de confirmación.');
      return;
    }
    toast.success('Te enviamos un correo nuevo. Revisa tu bandeja de entrada.');
  }

  return (
    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-warning/40 bg-warning/15 px-4 py-2 text-sm text-warning-subtle-foreground md:px-6">
      <span>
        Confirma tu correo ({session.user.email}) o la cuenta se elimina en {daysRemaining}{' '}
        {daysRemaining === 1 ? 'día' : 'días'}.
      </span>
      <Button variant="outline" size="sm" onClick={handleResend} disabled={isResending}>
        {isResending ? 'Enviando…' : 'Reenviar correo'}
      </Button>
    </div>
  );
}
