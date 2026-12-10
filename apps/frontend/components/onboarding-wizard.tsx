'use client';

import { useEffect, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { toast } from 'sonner';
import { AlertTriangle, Plus } from 'lucide-react';
import { authClient } from '../lib/auth-client';
import { api } from '../lib/api-client';
import { useDemoMode } from '../hooks/use-demo-mode';
import { GTM_ONBOARDING_SCOPES, GTM_ORG_ADMIN_PROVIDER } from '../lib/gtm-oauth';
import { useGtmAccounts, useGtmContainers, useCreateContainer, useSetupProperty } from '../hooks/use-gtm-onboarding';
import {
  useOrganizationDependentProperties,
  useOrganizationGoogleConnection,
} from '../hooks/use-organization-google-connection';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from './ui/alert-dialog';
import { Button } from './ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from './ui/dialog';
import { Input } from './ui/input';
import { Label } from './ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './ui/select';
import { Skeleton } from './ui/skeleton';
import { normalizeBaseUrl } from '../lib/base-url';
import { ContainerRoleForm } from './container-role-form';

const NEW_CONTAINER = '__new__';

/**
 * Procesa `?googleOrgConnection=1` al volver de la pantalla de consentimiento
 * de Google y reclama la cuenta recién autorizada para la organización activa
 * (ver ARCHITECTURE.md 13.7 — el POST no puede vivir en un hook de Better
 * Auth, no hay sesión/request ahí).
 *
 * Vive FUERA del wizard a propósito: en /settings se montan varios
 * <OnboardingWizard> a la vez (cta/icon/dashed, ver connection-panel.tsx) — si
 * el claim viviera en el wizard, cada instancia disparaba el POST y su toast
 * (bug real: salían 3 notificaciones "Cuenta de Google conectada"). Con un
 * único claimer montado una sola vez, el param se procesa exactamente una vez
 * y recién después se limpia la URL.
 */
export function GoogleConnectionClaimer() {
  const router = useRouter();
  const searchParams = useSearchParams();
  // isDemoMode: los 3 triggers quedan deshabilitados y nunca generan esta URL
  // desde dentro del sandbox, pero el query param puede llegar de afuera igual
  // (volver con el botón atrás del navegador desde un login real anterior, un
  // link guardado) — sin este chequeo, este efecto llamaba a POST
  // /organizations/active/google-connection (sin handler en el router demo) y
  // tiraba un toast de error confuso apenas se entraba a /settings con ese
  // param puesto (bug real encontrado en la verificación final).
  const { isDemoMode } = useDemoMode();
  const { claimConnection } = useOrganizationGoogleConnection();

  useEffect(() => {
    if (isDemoMode || searchParams.get('googleOrgConnection') !== '1') return;
    claimConnection.mutate(undefined, {
      onSuccess: () => toast.success('Cuenta de Google conectada para esta organización.'),
      onError: (error) =>
        toast.error(error instanceof Error ? error.message : 'No se pudo conectar la cuenta de Google.'),
      onSettled: () => router.replace('/settings'),
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams, isDemoMode]);

  return null;
}

/**
 * "Configurar propiedad nueva" — wizard self-service (ARCHITECTURE.md
 * sección 12.1): reemplaza los dos pasos que antes eran manuales/míos —
 * otorgar permisos Edit/Publish a las Service Accounts en GTM y registrar
 * la propiedad. Solo visible para `owner`/`admin` de
 * organización (mismo gate que el backend, `requireOrgAdmin`), pero el
 * backend SIEMPRE vuelve a chequear — esto es solo para no mostrar un botón
 * que va a fallar. El claim de `?googleOrgConnection=1` NO vive acá — ver
 * GoogleConnectionClaimer (este wizard se monta varias veces en /settings y
 * el claim debe correr una sola vez).
 */
export function OnboardingWizard({ variant = 'dashed' }: { variant?: 'dashed' | 'icon' | 'cta' } = {}) {
  const { data: activeMemberRole } = authClient.useActiveMemberRole();
  const isOrgAdmin = activeMemberRole?.role === 'owner' || activeMemberRole?.role === 'admin';
  // El wizard hace authClient.linkSocial() → redirige a la pantalla real de
  // consentimiento de Google, y las llamadas de GTM (accounts/containers/
  // setup) no tienen handler en el router demo (Fase 4 de la auditoría del
  // sandbox) — deshabilitado en vez de simular OAuth/credenciales de GTM
  // falsas, mismo criterio ya usado para "Invitar" en members-panel.tsx.
  const { isDemoMode } = useDemoMode();

  const [open, setOpen] = useState(false);
  const [accountId, setAccountId] = useState<string | null>(null);
  const [containerChoice, setContainerChoice] = useState<string>('');
  const [newContainerName, setNewContainerName] = useState('');
  const [alias, setAlias] = useState('');
  // Obligatorio (pedido explícito): sin esto, el chat tenía que preguntar o
  // adivinar el dominio del sitio en cada tarea sobre esta propiedad —
  // editable después desde el popup de detalles (property-details-dialog.tsx).
  const [baseUrl, setBaseUrl] = useState('');
  // Sin Client dedicado configurado (GOOGLE_ORG_ADMIN_OAUTH_CLIENT_ID/_SECRET
  // en el backend, ver ARCHITECTURE.md 13.7), el camino heredado (mismo
  // Client de login) sigue funcionando — mismo patrón de lectura ad hoc que
  // login-panel.tsx para /config/auth-providers.
  const [googleOrgAdminEnabled, setGoogleOrgAdminEnabled] = useState(false);
  useEffect(() => {
    api
      .get<{ google: boolean; googleOrgAdmin: boolean }>('/config/auth-providers')
      .then((config) => setGoogleOrgAdminEnabled(config.googleOrgAdmin))
      .catch(() => setGoogleOrgAdminEnabled(false));
  }, []);

  const accounts = useGtmAccounts(open);
  const containers = useGtmContainers(accountId);
  const createContainer = useCreateContainer();
  const setupProperty = useSetupProperty();
  const { connection } = useOrganizationGoogleConnection();
  // Ni bien el wizard es usable (isOrgAdmin), no recién al abrir el popup ni
  // al clickear "Conectar" — tiene que estar lista ANTES de esos dos
  // momentos, y es una lectura barata. Antes estaba atada a `open`, pero
  // handleOpen puede llamar a handleConnect() sin llegar a abrir el popup
  // (organización sin conexión todavía) — con `open` como condición, esa
  // rama nunca disparaba esta consulta y el aviso de "estas propiedades
  // quedarían desconectadas" se saltaba en silencio (bug real encontrado).
  const dependentProperties = useOrganizationDependentProperties(isOrgAdmin && !isDemoMode);
  const [confirmSwitchOpen, setConfirmSwitchOpen] = useState(false);
  // Paso siguiente a conectar: «¿Qué hace este contenedor?» (prellenado con la detección).
  const [roleStepAlias, setRoleStepAlias] = useState<string | null>(null);

  if (!isOrgAdmin) return null;

  async function proceedConnect() {
    const { error } = googleOrgAdminEnabled
      ? await authClient.linkSocial({
          provider: GTM_ORG_ADMIN_PROVIDER,
          callbackURL: '/settings?googleOrgConnection=1',
        })
      : await authClient.linkSocial({
          provider: 'google',
          scopes: GTM_ONBOARDING_SCOPES,
          callbackURL: '/settings?googleOrgConnection=1',
        });
    if (error) toast.error(error.message ?? 'No se pudo iniciar la conexión con Google.');
  }

  /**
   * Si ya hay propiedades de ESTA organización que dependen de su conexión
   * actual, avisar ANTES de mandar a la pantalla de Google: elegir ahí una
   * cuenta DISTINTA a la actual reemplaza la conexión de la organización y
   * revoca de verdad el acceso en GTM de esas propiedades. Elegir la MISMA
   * cuenta en la pantalla de Google no dispara nada de esto — pero acá no
   * hay forma de saber de antemano cuál va a elegir.
   */
  function handleConnect() {
    if ((dependentProperties.data?.length ?? 0) > 0) {
      setConfirmSwitchOpen(true);
      return;
    }
    void proceedConnect();
  }

  /** Punto de entrada de los 3 triggers (dashed/icon/cta): sin conexión de Google para esta organización todavía, va directo a la pantalla de Google — el popup del wizard solo tiene sentido una vez que ya hay algo que elegir (cuenta/contenedor) o algo que corregir (falta de scope). */
  function handleOpen() {
    if (connection?.connected && connection.hasManageUsersScope) {
      setOpen(true);
    } else {
      handleConnect();
    }
  }

  async function handleSubmit() {
    if (!accountId || !alias.trim()) return;

    // La URL se valida antes de crear nada: crear el contenedor y fallar después
    // dejaba uno de más en Tag Manager en cada reintento.
    const typedBaseUrl = normalizeBaseUrl(baseUrl);
    if (!typedBaseUrl) {
      toast.error('Ingresa una URL válida, por ejemplo https://tusitio.com.');
      return;
    }

    let containerId = containerChoice;
    if (containerChoice === NEW_CONTAINER) {
      if (!newContainerName.trim()) {
        toast.error('Ingresa un nombre para el contenedor nuevo.');
        return;
      }
      try {
        const created = await createContainer.mutateAsync({
          accountId,
          name: newContainerName.trim(),
          usageContext: ['web'],
        });
        containerId = created.containerId;
        // Si el registro falla, el reintento usa este contenedor y no crea otro.
        setContainerChoice(created.containerId);
      } catch (error) {
        toast.error(error instanceof Error ? error.message : 'No se pudo crear el contenedor.');
        return;
      }
    }
    if (!containerId) {
      toast.error('Elige o crea un contenedor.');
      return;
    }

    const typedAlias = alias.trim();
    setupProperty.mutate(
      { alias: typedAlias, accountId, containerId, baseUrl: typedBaseUrl },
      {
        // El backend reconoce una reconexión por CONTENEDOR de GTM, no por
        // alias (ver onboarding-routes.ts) — si ese contenedor ya existía
        // con otro alias (desconectado), lo reactiva con SU alias original
        // en vez de crear uno nuevo. `property.alias` es el que realmente
        // quedó — puede no ser el que se tipeó acá.
        onSuccess: (property) => {
          toast.success(
            property.alias === typedAlias
              ? `Propiedad "${property.alias}" conectada.`
              : `Ya estaba registrado como "${property.alias}". Se reconectó con ese nombre.`
          );
          setRoleStepAlias(property.alias);
          setAccountId(null);
          setContainerChoice('');
          setNewContainerName('');
          setAlias('');
          setBaseUrl('');
        },
        onError: (error) =>
          toast.error(error instanceof Error ? error.message : 'No se pudo completar la configuración.'),
      }
    );
  }

  const isBusy = createContainer.isPending || setupProperty.isPending;

  return (
    <>
      {!open &&
        (variant === 'icon' ? (
          <Button
            type="button"
            variant="outline"
            size="icon"
            onClick={handleOpen}
            disabled={isDemoMode}
            title={isDemoMode ? 'No disponible en el modo demo' : 'Configurar otra propiedad'}
          >
            <Plus className="h-4 w-4" />
            <span className="sr-only">Configurar otra propiedad</span>
          </Button>
        ) : variant === 'cta' ? (
          <Button
            type="button"
            variant="outline"
            onClick={handleOpen}
            disabled={isDemoMode}
            title={isDemoMode ? 'No disponible en el modo demo' : undefined}
            className="h-11 px-8"
          >
            Conectar
          </Button>
        ) : (
          <button
            type="button"
            onClick={handleOpen}
            disabled={isDemoMode}
            title={isDemoMode ? 'No disponible en el modo demo' : undefined}
            className="flex w-full items-center justify-center gap-2 rounded-lg border border-dashed border-border px-4 py-3 text-sm text-muted-foreground transition hover:border-foreground/40 hover:bg-muted hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:border-border disabled:hover:bg-transparent disabled:hover:text-muted-foreground"
          >
            <Plus className="h-4 w-4" />
            Configurar propiedad nueva
          </button>
        ))}

      <Dialog
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (!next) setRoleStepAlias(null);
        }}
      >
        <DialogContent aria-describedby={undefined}>
          <DialogHeader>
            <DialogTitle>Conectar propiedad</DialogTitle>
          </DialogHeader>

          {!roleStepAlias && accounts.isLoading && <Skeleton className="h-9 w-full" />}

          {/* Solo informativo (pedido explícito) — sin botón acá: el punto de
              entrada real para conectar/reconectar es handleOpen (el propio
              trigger del wizard), que ya manda directo a Google cuando hace
              falta. Este mensaje solo puede llegar a verse en el caso raro
              de que la llamada real a GTM falle DESPUÉS de haber abierto el
              popup (ver handleOpen) — no necesita su propia acción duplicada. */}
          {!roleStepAlias && !accounts.isLoading && accounts.isError && (
            <p className="text-sm text-muted-foreground">
              Hace falta conectar la cuenta de Google de esta organización con permiso para administrar usuarios de GTM
              antes de seguir. Esa cuenta tiene que ser administradora de la cuenta de GTM correspondiente.
            </p>
          )}

          {roleStepAlias && (
            <ContainerRoleForm
              alias={roleStepAlias}
              autoDetect
              askTaggingStyles
              onSaved={() => {
                setRoleStepAlias(null);
                setOpen(false);
              }}
            />
          )}

          {!roleStepAlias && !accounts.isLoading && !accounts.isError && (
            <div className="flex flex-col gap-4">
              <div className="flex flex-col gap-1">
                <Label htmlFor="onboarding-account">Cuenta de GTM</Label>
                <Select
                  value={accountId ?? ''}
                  onValueChange={(value) => {
                    setAccountId(value);
                    setContainerChoice('');
                  }}
                >
                  <SelectTrigger id="onboarding-account">
                    <SelectValue placeholder="Elige una cuenta" />
                  </SelectTrigger>
                  <SelectContent>
                    {accounts.data?.map((a) => (
                      <SelectItem key={a.accountId} value={a.accountId}>
                        {a.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              {accountId && (
                <div className="flex flex-col gap-1">
                  <Label htmlFor="onboarding-container">Contenedor</Label>
                  <Select value={containerChoice} onValueChange={setContainerChoice}>
                    <SelectTrigger id="onboarding-container">
                      <SelectValue placeholder={containers.isLoading ? 'Cargando…' : 'Elige un contenedor'} />
                    </SelectTrigger>
                    <SelectContent>
                      {containers.data?.map((c) => (
                        <SelectItem key={c.containerId} value={c.containerId}>
                          {c.name} ({c.publicId})
                        </SelectItem>
                      ))}
                      <SelectItem value={NEW_CONTAINER}>+ Crear contenedor nuevo</SelectItem>
                    </SelectContent>
                  </Select>
                  {containers.isError && (
                    <div className="flex items-center justify-between gap-2 text-sm text-muted-foreground">
                      <span>No se pudieron cargar los contenedores de esta cuenta.</span>
                      <Button type="button" variant="outline" size="sm" onClick={() => void containers.refetch()}>
                        Reintentar
                      </Button>
                    </div>
                  )}
                </div>
              )}

              {containerChoice === NEW_CONTAINER && (
                <div className="flex flex-col gap-1">
                  <Label htmlFor="onboarding-new-container">Nombre del contenedor nuevo</Label>
                  <Input
                    id="onboarding-new-container"
                    value={newContainerName}
                    onChange={(event) => setNewContainerName(event.target.value)}
                  />
                </div>
              )}

              {containerChoice && (
                <div className="flex flex-col gap-1">
                  <Label htmlFor="onboarding-alias">Alias de la propiedad</Label>
                  <Input id="onboarding-alias" value={alias} onChange={(event) => setAlias(event.target.value)} />
                </div>
              )}

              {containerChoice && (
                <div className="flex flex-col gap-1">
                  <Label htmlFor="onboarding-base-url">Dominio</Label>
                  <Input
                    id="onboarding-base-url"
                    placeholder="https://tusitio.com"
                    value={baseUrl}
                    onChange={(event) => setBaseUrl(event.target.value)}
                  />
                  <p className="text-xs text-muted-foreground">
                    Se usa como referencia al configurar seguimientos en esta propiedad. Puedes editarlo después.
                  </p>
                </div>
              )}

              <div className="flex justify-end pt-2">
                <Button
                  type="button"
                  onClick={handleSubmit}
                  disabled={isBusy || !containerChoice || !alias.trim() || !baseUrl.trim()}
                >
                  Conectar
                </Button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* Fuera del Dialog principal a propósito: puede dispararse desde
          handleOpen sin que el popup "Vincular propiedad" llegue a abrirse
          (sin conexión de Google para esta organización todavía, ver handleOpen). */}
      <AlertDialog open={confirmSwitchOpen} onOpenChange={setConfirmSwitchOpen}>
        <AlertDialogContent>
          <AlertDialogHeader icon={AlertTriangle}>
            <AlertDialogTitle>¿Reemplazar la conexión de Google de esta organización?</AlertDialogTitle>
            <AlertDialogDescription>
              Si eliges una cuenta distinta a la que ya está conectada, ocurrirá lo siguiente:
            </AlertDialogDescription>
            <ul className="flex flex-col gap-1.5 text-sm text-muted-foreground">
              <li>
                <strong className="font-medium text-foreground">Se revoca el acceso en GTM</strong> de estas
                propiedades: {dependentProperties.data?.map((p) => p.alias).join(', ')}.
              </li>
              <li>Solo afecta a esta organización. Tus otras organizaciones y tu inicio de sesión quedan igual.</li>
              <li>Si vas a elegir la misma cuenta, no pasa nada.</li>
            </ul>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancelar</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                setConfirmSwitchOpen(false);
                void proceedConnect();
              }}
            >
              Continuar
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
