'use client';

import { useState } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { toast } from 'sonner';
import { Info, Pencil, Plus } from 'lucide-react';
import { useNotificationPreferences, useSaveNotificationPreferences } from '../hooks/use-notification-preferences';
import { Button } from './ui/button';
import { Checkbox } from './ui/checkbox';
import { Input } from './ui/input';
import { Label } from './ui/label';
import { Skeleton } from './ui/skeleton';
import { ErrorState } from './error-state';

// Mismo shape que updateBodySchema en src/notifications/routes.ts.
const preferencesFormSchema = z.object({
  email: z.string().email('Ingresa un correo válido.'),
  // '' es válido acá — significa "sin segundo correo" (ver el PUT del backend, que lo guarda como null).
  secondaryEmail: z.union([z.literal(''), z.string().email('Ingresa un correo válido.')]),
  notifyApprovalReady: z.boolean(),
  notifyPublished: z.boolean(),
  notifyGa4Alerts: z.boolean(),
  notifyValidationFailures: z.boolean(),
});
type PreferencesFormValues = z.infer<typeof preferencesFormSchema>;

export function NotificationPreferencesPanel() {
  const { data: preferences, isLoading, isError, error, refetch } = useNotificationPreferences();
  const save = useSaveNotificationPreferences();
  // Bloqueado por default (pedido explícito): el email ya viene precargado
  // con el de la cuenta desde el alta (ver src/auth/auth.ts), así que
  // mostrarlo como texto libre editable invitaba a tocarlo sin querer. El
  // lápiz lo desbloquea para el caso real de querer mandarlo a otro lado.
  const [isEditingEmail, setIsEditingEmail] = useState(false);
  // El campo del segundo correo arranca escondido detrás de un "+" (pedido
  // explícito) — recién se abre al tocarlo, o solo si ya había uno guardado.
  const [isAddingSecondaryEmail, setIsAddingSecondaryEmail] = useState(false);

  const form = useForm<PreferencesFormValues>({
    resolver: zodResolver(preferencesFormSchema),
    // Mantiene todos los campos controlados desde el primer render. Sin
    // estos defaults, los tres Checkbox nacían con `checked=undefined` y al
    // terminar el fetch cambiaban a boolean, lo que React advierte como una
    // transición uncontrolled -> controlled.
    defaultValues: {
      email: '',
      secondaryEmail: '',
      notifyApprovalReady: true,
      notifyPublished: true,
      notifyGa4Alerts: true,
      notifyValidationFailures: true,
    },
    values: preferences
      ? {
          email: preferences.email ?? '',
          secondaryEmail: preferences.secondaryEmail ?? '',
          notifyApprovalReady: preferences.notifyApprovalReady,
          notifyPublished: preferences.notifyPublished,
          notifyGa4Alerts: preferences.notifyGa4Alerts,
          // Preferencias guardadas antes de esta opción no la traen: queda activa.
          notifyValidationFailures: preferences.notifyValidationFailures ?? true,
        }
      : undefined,
  });

  if (isLoading) {
    return (
      <div className="flex flex-col gap-3">
        <Skeleton className="h-9 w-full" />
        <Skeleton className="h-9 w-full" />
      </div>
    );
  }

  if (isError) {
    return (
      <ErrorState
        message={error instanceof Error ? error.message : 'No se pudieron cargar las preferencias.'}
        onRetry={() => refetch()}
      />
    );
  }

  function handleSave(values: PreferencesFormValues) {
    // `secondaryEmail` viaja tal cual, incluso en '' — vacío es la forma de
    // pedirle al backend que lo saque (distinto de omitir el campo, que
    // significa "no lo toques", ver src/notifications/routes.ts).
    save.mutate(values, {
      onSuccess: () => {
        toast.success('Preferencias guardadas');
        setIsEditingEmail(false);
      },
      onError: (err) => toast.error(err instanceof Error ? err.message : 'No se pudo guardar.'),
    });
  }

  const showSecondaryEmail = isAddingSecondaryEmail || Boolean(form.watch('secondaryEmail'));

  return (
    <form onSubmit={form.handleSubmit(handleSave)} className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <Label htmlFor="notification-email">Correo de contacto</Label>
        <div className="flex w-full items-center gap-2">
          {isEditingEmail ? (
            <Input id="notification-email" type="email" {...form.register('email')} className="flex-1" autoFocus />
          ) : (
            <>
              <span className="flex h-9 flex-1 items-center truncate rounded-md border border-border bg-muted px-3 text-sm text-foreground">
                {form.watch('email')}
              </span>
              <Button
                type="button"
                variant="outline"
                size="icon"
                onClick={() => setIsEditingEmail(true)}
                aria-label="Editar correo de contacto"
                title="Editar correo de contacto"
              >
                <Pencil className="h-4 w-4" />
              </Button>
            </>
          )}
          {/* Independiente de editar el email de contacto (pedido explícito: "no debería ocultarse") — sigue disponible mientras se edita. */}
          {!showSecondaryEmail && (
            <Button
              type="button"
              variant="outline"
              size="icon"
              onClick={() => setIsAddingSecondaryEmail(true)}
              aria-label="Agregar un segundo correo"
              title="Agregar un segundo correo"
            >
              <Plus className="h-4 w-4" />
            </Button>
          )}
        </div>
        {form.formState.errors.email && (
          <p className="text-xs text-muted-foreground">{form.formState.errors.email.message}</p>
        )}
      </div>

      {showSecondaryEmail && (
        <div className="flex flex-col gap-1">
          <Label htmlFor="notification-secondary-email">Segundo correo (opcional)</Label>
          <Input
            id="notification-secondary-email"
            type="email"
            placeholder="alguien-mas@ejemplo.com"
            {...form.register('secondaryEmail')}
            className="w-full"
            autoFocus={isAddingSecondaryEmail}
          />
          <p className="text-xs text-muted-foreground">
            Recibe siempre una copia de estos avisos, además del correo de contacto.
          </p>
          {form.formState.errors.secondaryEmail && (
            <p className="text-xs text-muted-foreground">{form.formState.errors.secondaryEmail.message}</p>
          )}
        </div>
      )}

      <label className="flex items-center gap-2 text-sm">
        <Controller
          control={form.control}
          name="notifyApprovalReady"
          render={({ field }) => <Checkbox checked={field.value} onCheckedChange={field.onChange} />}
        />
        Avisar cuando haya cambios listos para aprobar
      </label>

      <label className="flex items-center gap-2 text-sm">
        <Controller
          control={form.control}
          name="notifyPublished"
          render={({ field }) => <Checkbox checked={field.value} onCheckedChange={field.onChange} />}
        />
        Avisar cuando se publique un cambio
      </label>

      <label className="flex items-center gap-2 text-sm">
        <Controller
          control={form.control}
          name="notifyGa4Alerts"
          render={({ field }) => <Checkbox checked={field.value} onCheckedChange={field.onChange} />}
        />
        Avisar cuando Monitoreo detecte un evento fallido o degradado en GA4
      </label>

      <label className="flex items-center gap-2 text-sm">
        <Controller
          control={form.control}
          name="notifyValidationFailures"
          render={({ field }) => <Checkbox checked={field.value} onCheckedChange={field.onChange} />}
        />
        Avisar cuando un evento publicado falle al validarlo en el sitio
      </label>

      <div className="flex items-start gap-2 rounded-lg border border-primary/30 bg-primary/10 p-3 text-primary">
        <Info className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
        <p className="text-xs leading-relaxed">
          Por seguridad, los avisos de versiones revertidas están siempre activos y no se pueden desactivar.
        </p>
      </div>

      {/* Solo aparece si hay algo sin guardar (pedido explícito) — evita un botón siempre presente que no hace nada distinto la mayoría de las veces. */}
      {form.formState.isDirty && (
        <Button type="submit" disabled={save.isPending} className="w-full">
          Guardar preferencias
        </Button>
      )}
    </form>
  );
}
