'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { AlertTriangle } from 'lucide-react';
import { toast } from 'sonner';
import { authClient } from '../lib/auth-client';
import { useCurrentUser } from '../hooks/use-current-user';
import { useDemoMode } from '../hooks/use-demo-mode';
import { useUsernameAvailability } from '../hooks/use-username-availability';
import { useGoogleAccountLink, useUnlinkGoogleAccount } from '../hooks/use-google-account-link';
import { useActiveOrganization } from '../hooks/use-active-organization';
import { useMyOrganizationRoles } from '../hooks/use-my-organization-roles';
import { useMyPropertyRole } from '../hooks/use-my-property-role';
import { useProperties } from '../hooks/use-properties';
import { ORGANIZATION_ROLE_LABEL, PROPERTY_ROLE_LABEL } from '../lib/organization-role';
import type { GtmProperty } from '../lib/types';
import { SettingsSection } from './settings-section';
import { PageContainer, PageHeader } from './page-layout';
import { Badge } from './ui/badge';
import { Button } from './ui/button';
import { GoogleIcon } from './ui/google-icon';
import { Input } from './ui/input';
import { Label } from './ui/label';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from './ui/alert-dialog';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from './ui/dialog';

const MIN_PASSWORD_LENGTH = 8;

/** Una fila de propiedad con el rol real del usuario ahí — un hook por fila, nunca un loop de hooks en el componente padre. */
function PropertyRoleRow({ property }: { property: GtmProperty }) {
  const { role } = useMyPropertyRole(property.alias);
  return (
    <div className="flex items-center justify-between gap-4">
      <dt className="min-w-0 truncate font-mono text-sm text-muted-foreground">{property.alias}</dt>
      <dd className="shrink-0 font-medium text-foreground">{role ? PROPERTY_ROLE_LABEL[role] : '—'}</dd>
    </div>
  );
}

/**
 * El valor de un campo de "Datos de la cuenta" (Nombre/Usuario/Correo), a la
 * vez trigger del diálogo de edición — sin ícono: el propio texto es el
 * control, con subrayado al pasar el mouse como única señal de que se puede
 * clickear. Elemento nativo `<button>` como hijo directo de `DialogTrigger
 * asChild` (no un componente propio) para que Radix pueda clonarle
 * ref/onClick sin necesitar reenvío manual.
 */
const CLICKABLE_FIELD_VALUE_CLASS =
  'max-w-[16rem] cursor-pointer truncate text-left font-medium text-foreground underline-offset-4 hover:underline focus-visible:underline';

/**
 * Pantalla de cuenta personal (`/account`, linkeada desde el popover de
 * `user-menu.tsx`) — separada de Ajustes a propósito, ver el comentario de
 * `settings-panel.tsx`: Ajustes es solo config de organización/propiedad,
 * la sesión personal vive acá. Muestra los datos propios de la cuenta
 * (nombre/usuario/correo, `use-current-user.ts`) y la cuenta de Google del
 * login (`use-google-account-link.ts`) — nunca la conexión de GTM de la
 * organización, esa sigue en Ajustes → Conexión.
 */
export function AccountPanel() {
  const [isDesktop, setIsDesktop] = useState(false);
  useEffect(() => { setIsDesktop(window.desktopBridge?.isDesktop === true); }, []);
  const { name: currentName, username: currentUsername, email } = useCurrentUser();
  const { isDemoMode } = useDemoMode();
  const { data: link, isLoading } = useGoogleAccountLink();
  const unlinkAccount = useUnlinkGoogleAccount();
  const { organizations, activeOrganization } = useActiveOrganization();
  const { rolesByOrgId } = useMyOrganizationRoles();
  const { data: properties } = useProperties();

  function handleUnlink() {
    if (!link?.accountId) return;
    unlinkAccount.mutate(link.accountId, {
      onSuccess: () => toast.success('Se desconectó la cuenta de Google de tu inicio de sesión.'),
      onError: (error) => toast.error(error instanceof Error ? error.message : 'No se pudo desconectar la cuenta.'),
    });
  }

  // Nombre/usuario/correo se editan cada uno en su propio diálogo (pedido
  // explícito) — la fila muestra el valor real de solo lectura, el lápiz
  // abre el diálogo con el campo editable. El borrador se carga desde el
  // valor real recién AL ABRIR el diálogo (nunca en un efecto de montaje),
  // así nunca arrastra algo tipeado de una apertura anterior ni se pisa con
  // un refresco de sesión mientras está cerrado.
  const [nameDialogOpen, setNameDialogOpen] = useState(false);
  const [nameDraft, setNameDraft] = useState('');
  const [isSavingName, setIsSavingName] = useState(false);
  const canSaveName = nameDraft.trim().length > 0 && nameDraft.trim() !== currentName && !isSavingName && !isDemoMode;

  function handleNameDialogOpenChange(open: boolean) {
    setNameDialogOpen(open);
    if (open) setNameDraft(currentName);
  }

  async function handleSaveName(event: FormEvent) {
    event.preventDefault();
    if (!canSaveName) return;

    setIsSavingName(true);
    const { error } = await authClient.updateUser({ name: nameDraft.trim() });
    setIsSavingName(false);

    if (error) {
      toast.error(error.message ?? 'No se pudo guardar el nombre.');
      return;
    }
    toast.success('Se actualizó tu nombre.');
    setNameDialogOpen(false);
  }

  const [usernameDialogOpen, setUsernameDialogOpen] = useState(false);
  const [usernameDraft, setUsernameDraft] = useState('');
  const [isSavingUsername, setIsSavingUsername] = useState(false);
  const usernameChanged = usernameDraft.trim() !== currentUsername;
  const { status: usernameStatus } = useUsernameAvailability(usernameChanged ? usernameDraft.trim() : '');
  const canSaveUsername =
    usernameDraft.trim().length >= 3 &&
    usernameChanged &&
    usernameStatus === 'available' &&
    !isSavingUsername &&
    !isDemoMode;

  function handleUsernameDialogOpenChange(open: boolean) {
    setUsernameDialogOpen(open);
    if (open) setUsernameDraft(currentUsername);
  }

  async function handleSaveUsername(event: FormEvent) {
    event.preventDefault();
    if (!canSaveUsername) return;

    setIsSavingUsername(true);
    const { error } = await authClient.updateUser({ username: usernameDraft.trim() });
    setIsSavingUsername(false);

    if (error) {
      toast.error(error.message ?? 'No se pudo guardar el usuario.');
      return;
    }
    toast.success('Se actualizó tu usuario.');
    setUsernameDialogOpen(false);
  }

  // Cambiar el correo pide confirmación desde el correo nuevo (better-auth
  // `user.changeEmail`, ver src/auth/auth.ts) — nunca se aplica de forma
  // inmediata, así que el diálogo siempre se cierra mostrando el correo
  // actual real, nunca la dirección todavía sin confirmar como si ya lo
  // fuera.
  const [emailDialogOpen, setEmailDialogOpen] = useState(false);
  const [emailDraft, setEmailDraft] = useState('');
  const [isRequestingEmailChange, setIsRequestingEmailChange] = useState(false);
  const trimmedEmailDraft = emailDraft.trim();
  const emailChanged = trimmedEmailDraft.toLowerCase() !== email.toLowerCase();
  const isEmailDraftValid = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmailDraft);
  const canRequestEmailChange = emailChanged && isEmailDraftValid && !isRequestingEmailChange && !isDemoMode;

  function handleEmailDialogOpenChange(open: boolean) {
    setEmailDialogOpen(open);
    if (open) setEmailDraft(email);
  }

  async function handleRequestEmailChange(event: FormEvent) {
    event.preventDefault();
    if (!canRequestEmailChange) return;

    setIsRequestingEmailChange(true);
    const { error } = await authClient.changeEmail({ newEmail: trimmedEmailDraft, callbackURL: '/account' });
    setIsRequestingEmailChange(false);

    if (error) {
      toast.error(error.message ?? 'No se pudo pedir el cambio de correo.');
      return;
    }
    toast.success(`Te enviamos un enlace de confirmación a ${trimmedEmailDraft}. El correo cambia cuando lo confirmes desde ese enlace.`);
    setEmailDialogOpen(false);
  }

  const [passwordDialogOpen, setPasswordDialogOpen] = useState(false);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [isChangingPassword, setIsChangingPassword] = useState(false);

  const passwordsMatch = newPassword.length > 0 && newPassword === confirmPassword;
  const canChangePassword =
    currentPassword.length > 0 &&
    newPassword.length >= MIN_PASSWORD_LENGTH &&
    passwordsMatch &&
    !isChangingPassword &&
    !isDemoMode;

  function resetPasswordForm() {
    setCurrentPassword('');
    setNewPassword('');
    setConfirmPassword('');
  }

  // Cerrar el diálogo (con la X, Escape, o clic afuera) sin haber enviado
  // descarta lo tipeado — nunca queda una contraseña a medio escribir
  // colgada en memoria hasta la próxima vez que se abra.
  function handlePasswordDialogOpenChange(open: boolean) {
    setPasswordDialogOpen(open);
    if (!open) resetPasswordForm();
  }

  async function handleChangePassword(event: FormEvent) {
    event.preventDefault();
    if (!canChangePassword) return;

    setIsChangingPassword(true);
    const { error } = await authClient.changePassword({ currentPassword, newPassword });
    setIsChangingPassword(false);

    if (error) {
      toast.error(error.message ?? 'No se pudo cambiar la contraseña.');
      return;
    }
    toast.success('Se actualizó tu contraseña.');
    resetPasswordForm();
    setPasswordDialogOpen(false);
  }

  return (
    <PageContainer id="account-panel" testId="account-panel" width="default" className="gap-12">
      <PageHeader
        title="Mi cuenta"
        description="Administra cómo inicias sesión en tu cuenta personal, sin tocar la conexión de tu organización a GTM."
      />

        <SettingsSection title="Datos de la cuenta" description="Tu nombre, usuario y correo de acceso a la plataforma.">
          <dl className="flex flex-col gap-4 text-sm">
            <div className="flex items-center justify-between gap-4">
              <dt className="text-muted-foreground">Nombre</dt>
              <dd>
                <Dialog open={nameDialogOpen} onOpenChange={handleNameDialogOpenChange}>
                  <DialogTrigger asChild>
                    <button type="button" aria-label="Editar nombre" className={CLICKABLE_FIELD_VALUE_CLASS}>
                      {currentName}
                    </button>
                  </DialogTrigger>
                  <DialogContent aria-describedby={undefined}>
                    <DialogHeader>
                      <DialogTitle>Editar nombre</DialogTitle>
                    </DialogHeader>
                    <form onSubmit={handleSaveName} className="flex flex-col gap-4">
                      <div className="flex flex-col gap-1.5">
                        <Label htmlFor="account-name">Nombre</Label>
                        <Input id="account-name" value={nameDraft} onChange={(event) => setNameDraft(event.target.value)} />
                      </div>
                      <Button
                        type="submit"
                        disabled={!canSaveName}
                        title={isDemoMode ? 'No disponible en el modo demo' : undefined}
                        className="self-start"
                      >
                        Guardar
                      </Button>
                    </form>
                  </DialogContent>
                </Dialog>
              </dd>
            </div>

            <div className="flex items-center justify-between gap-4">
              <dt className="text-muted-foreground">Usuario</dt>
              <dd>
                <Dialog open={usernameDialogOpen} onOpenChange={handleUsernameDialogOpenChange}>
                  <DialogTrigger asChild>
                    <button type="button" aria-label="Editar usuario" className={CLICKABLE_FIELD_VALUE_CLASS}>
                      {currentUsername}
                    </button>
                  </DialogTrigger>
                  <DialogContent aria-describedby={undefined}>
                    <DialogHeader>
                      <DialogTitle>Editar usuario</DialogTitle>
                    </DialogHeader>
                    <form onSubmit={handleSaveUsername} className="flex flex-col gap-4">
                      <div className="flex flex-col gap-1.5">
                        <Label htmlFor="account-username">Usuario</Label>
                        <Input
                          id="account-username"
                          value={usernameDraft}
                          onChange={(event) => setUsernameDraft(event.target.value)}
                          aria-invalid={usernameChanged && (usernameStatus === 'taken' || usernameStatus === 'invalid')}
                        />
                        {usernameChanged && usernameStatus === 'checking' && (
                          <p className="text-xs text-muted-foreground">Verificando disponibilidad…</p>
                        )}
                        {usernameChanged && usernameStatus === 'available' && (
                          <p className="text-xs text-success-subtle-foreground">Usuario disponible.</p>
                        )}
                        {usernameChanged && usernameStatus === 'taken' && (
                          <p className="text-xs text-destructive">Ese usuario ya está en uso.</p>
                        )}
                        {usernameChanged && usernameStatus === 'invalid' && (
                          <p className="text-xs text-destructive">
                            Debe tener al menos 3 caracteres, solo letras, números, punto o guion bajo.
                          </p>
                        )}
                      </div>
                      <Button
                        type="submit"
                        disabled={!canSaveUsername}
                        title={isDemoMode ? 'No disponible en el modo demo' : undefined}
                        className="self-start"
                      >
                        Guardar
                      </Button>
                    </form>
                  </DialogContent>
                </Dialog>
              </dd>
            </div>

            <div className="flex items-center justify-between gap-4">
              <dt className="text-muted-foreground">Correo</dt>
              <dd>
                <Dialog open={emailDialogOpen} onOpenChange={handleEmailDialogOpenChange}>
                  <DialogTrigger asChild>
                    <button type="button" aria-label="Editar correo" className={CLICKABLE_FIELD_VALUE_CLASS}>
                      {email}
                    </button>
                  </DialogTrigger>
                  <DialogContent aria-describedby={undefined}>
                    <DialogHeader>
                      <DialogTitle>Editar correo</DialogTitle>
                    </DialogHeader>
                    <form onSubmit={handleRequestEmailChange} className="flex flex-col gap-4">
                      <div className="flex flex-col gap-1.5">
                        <Label htmlFor="account-email">Correo</Label>
                        <Input
                          id="account-email"
                          type="email"
                          value={emailDraft}
                          onChange={(event) => setEmailDraft(event.target.value)}
                        />
                        {trimmedEmailDraft.length > 0 && !isEmailDraftValid && (
                          <p className="text-xs text-destructive">Escribe un correo válido.</p>
                        )}
                        <p className="text-xs text-muted-foreground">
                          Te enviaremos un enlace de confirmación al correo nuevo. El cambio se aplica cuando lo
                          confirmes desde ese enlace.
                        </p>
                      </div>
                      <Button
                        type="submit"
                        disabled={!canRequestEmailChange}
                        title={isDemoMode ? 'No disponible en el modo demo' : undefined}
                        className="self-start"
                      >
                        Enviar confirmación
                      </Button>
                    </form>
                  </DialogContent>
                </Dialog>
              </dd>
            </div>
          </dl>
        </SettingsSection>

        <SettingsSection
          title="Organizaciones y roles"
          description="Las organizaciones a las que perteneces y qué rol tienes en cada una."
        >
          {organizations.length === 0 ? (
            <p className="text-sm text-muted-foreground">Todavía no perteneces a ninguna organización.</p>
          ) : (
            <dl className="flex flex-col gap-4 text-sm">
              {organizations.map((organization) => (
                <div key={organization.id} className="flex items-center justify-between gap-4">
                  <dt className="flex min-w-0 items-center gap-2 truncate">
                    <span className="truncate font-medium text-foreground">{organization.name}</span>
                    {organization.id === activeOrganization?.id && (
                      <Badge variant="success" className="shrink-0">
                        Activa
                      </Badge>
                    )}
                  </dt>
                  <dd className="shrink-0 text-muted-foreground">
                    {rolesByOrgId.get(organization.id) ? ORGANIZATION_ROLE_LABEL[rolesByOrgId.get(organization.id)!] : '—'}
                  </dd>
                </div>
              ))}
            </dl>
          )}
        </SettingsSection>

        {properties && properties.length > 0 && (
          <SettingsSection
            title="Roles por propiedad"
            description="Tu rol en cada propiedad de la organización activa."
          >
            <dl className="flex flex-col gap-4 text-sm">
              {properties.map((property) => (
                <PropertyRoleRow key={property.alias} property={property} />
              ))}
            </dl>
          </SettingsSection>
        )}

        <SettingsSection title="Contraseña" description="Cambia tu contraseña de acceso a la plataforma.">
          <div className="flex items-center justify-between gap-4">
            <span aria-hidden="true" className="text-sm tracking-widest text-muted-foreground">
              ********
            </span>
            <Dialog open={passwordDialogOpen} onOpenChange={handlePasswordDialogOpenChange}>
              <DialogTrigger asChild>
                <Button type="button" variant="outline" className="w-44">
                  Cambiar contraseña
                </Button>
              </DialogTrigger>
              <DialogContent aria-describedby={undefined}>
                <DialogHeader>
                  <DialogTitle>Cambiar contraseña</DialogTitle>
                </DialogHeader>
                <form onSubmit={handleChangePassword} className="flex flex-col gap-4">
                  <div className="flex flex-col gap-1.5">
                    <Label htmlFor="account-current-password">Contraseña actual</Label>
                    <Input
                      id="account-current-password"
                      type="password"
                      autoComplete="current-password"
                      value={currentPassword}
                      onChange={(event) => setCurrentPassword(event.target.value)}
                    />
                  </div>
                  <div className="flex flex-col gap-1.5">
                    <Label htmlFor="account-new-password">Contraseña nueva</Label>
                    <Input
                      id="account-new-password"
                      type="password"
                      autoComplete="new-password"
                      value={newPassword}
                      onChange={(event) => setNewPassword(event.target.value)}
                    />
                    <p className="text-xs text-muted-foreground">Mínimo {MIN_PASSWORD_LENGTH} caracteres.</p>
                  </div>
                  <div className="flex flex-col gap-1.5">
                    <Label htmlFor="account-confirm-password">Confirmar contraseña nueva</Label>
                    <Input
                      id="account-confirm-password"
                      type="password"
                      autoComplete="new-password"
                      value={confirmPassword}
                      onChange={(event) => setConfirmPassword(event.target.value)}
                    />
                    {confirmPassword.length > 0 && !passwordsMatch && (
                      <p className="text-xs text-destructive">Las contraseñas no coinciden.</p>
                    )}
                  </div>
                  <Button
                    type="submit"
                    disabled={!canChangePassword}
                    title={isDemoMode ? 'No disponible en el modo demo' : undefined}
                    className="self-start"
                  >
                    Guardar contraseña
                  </Button>
                </form>
              </DialogContent>
            </Dialog>
          </div>
        </SettingsSection>

        {/* En escritorio la cuenta de Google es la del inicio de sesión: no se conectan ni desvinculan otras. */}
        {isDesktop && !isDemoMode ? null : <SettingsSection
          title="Cuenta de Google"
          description="Si iniciaste sesión con Google, esta es la cuenta conectada. Desconéctala si elegiste la cuenta equivocada."
        >
          {isLoading ? (
            <p className="text-sm text-muted-foreground">Cargando…</p>
          ) : link?.connected ? (
            <div className="flex items-center justify-between gap-4">
              <div className="flex min-w-0 items-center gap-3">
                <span
                  aria-hidden="true"
                  className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-border bg-card"
                >
                  <GoogleIcon className="h-4 w-4" />
                </span>
                <span className="min-w-0 truncate text-sm font-medium text-foreground">
                  {link.email ?? 'Cuenta de Google conectada'}
                </span>
              </div>
              <AlertDialog>
                <AlertDialogTrigger asChild>
                  <Button variant="outline" className="w-44" disabled={unlinkAccount.isPending}>
                    Desconectar
                  </Button>
                </AlertDialogTrigger>
                <AlertDialogContent>
                  <AlertDialogHeader icon={AlertTriangle}>
                    <AlertDialogTitle>¿Desconectar esta cuenta de Google?</AlertDialogTitle>
                    <AlertDialogDescription>
                      Dejarás de poder iniciar sesión con esta cuenta. Si todavía tiene acceso a alguna propiedad de
                      GTM de una conexión anterior, también se revoca. Si tu navegador sigue con la sesión de esta
                      cuenta de Google iniciada, al volver a conectar te va a elegir la misma. Cierra sesión de esa cuenta
                      en Google o usa una ventana privada antes de intentarlo nuevamente.
                    </AlertDialogDescription>
                  </AlertDialogHeader>
                  <AlertDialogFooter>
                    <AlertDialogCancel>Cancelar</AlertDialogCancel>
                    <AlertDialogAction onClick={handleUnlink}>Desconectar</AlertDialogAction>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">No hay ninguna cuenta de Google conectada a tu inicio de sesión.</p>
          )}
        </SettingsSection>}
    </PageContainer>
  );
}
