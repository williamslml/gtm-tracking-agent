'use client';

/**
 * Lo que le falta a una cuenta para empezar, en orden: su nombre, la conexión
 * con Google y un espacio. Quien llegó con una invitación ya está dentro de uno.
 */
import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { useDesktopIdentity, DESKTOP_IDENTITY_KEY } from '../hooks/use-desktop-identity';
import { useDesktopSpaces } from '../hooks/use-desktop-spaces';
import { setProfile } from '../lib/desktop-identity';
import { finishOnboarding, getOnboardingStep, setOnboardingStep, type OnboardingStep } from '../lib/desktop-onboarding';
import { joinSpace } from '../lib/space-client';
import { api } from '../lib/api-client';
import { errorMessage } from '../lib/error-message';
import { Button } from './ui/button';
import { Badge } from './ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from './ui/card';
import { Input } from './ui/input';
import { Label } from './ui/label';
import { Skeleton } from './ui/skeleton';
import { DesktopWorkspacePicker } from './desktop-workspace-picker';
import { useUnlockGate } from './desktop-unlock-dialog';

const STEP_TITLE: Record<OnboardingStep, string> = {
  profile: 'Completa tu perfil',
  google: 'Conecta tu cuenta de Google',
  space: 'Elige tu espacio',
};

export function DesktopCompleteProfilePanel() {
  const router = useRouter();
  const { account, isLoading } = useDesktopIdentity();
  const [step, setStep] = useState<OnboardingStep | null>(null);

  useEffect(() => {
    if (isLoading) return;
    if (!account) { router.replace('/login'); return; }
    setStep(account.displayName ? getOnboardingStep(account.id) ?? 'space' : 'profile');
  }, [isLoading, account, router]);

  if (isLoading || !account || !step) return <div className="flex min-h-screen items-center justify-center bg-background p-6"><Skeleton className="h-64 w-full max-w-md" /></div>;

  function advance(next: OnboardingStep) {
    setOnboardingStep(account!.id, next);
    setStep(next);
  }

  function finish() {
    finishOnboarding(account!.id);
    router.replace('/');
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-background p-6 text-foreground">
      <Card className="w-full max-w-md shadow-sm">
        <CardHeader>
          <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Paso {['profile', 'google', 'space'].indexOf(step) + 1} de 3</p>
          <CardTitle>{STEP_TITLE[step]}</CardTitle>
        </CardHeader>
        <CardContent>
          {step === 'profile' && <ProfileStep initialName={account.displayName ?? ''} onDone={() => advance('google')} />}
          {step === 'google' && <GoogleStep email={account.email} onDone={() => advance('space')} />}
          {step === 'space' && <SpaceStep onDone={finish} />}
        </CardContent>
      </Card>
    </main>
  );
}

function ProfileStep({ initialName, onDone }: { initialName: string; onDone: () => void }) {
  const queryClient = useQueryClient();
  const [displayName, setDisplayName] = useState(initialName);
  const [busy, setBusy] = useState(false);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!displayName.trim() || busy) return;
    setBusy(true);
    try {
      await setProfile(displayName);
      await queryClient.invalidateQueries({ queryKey: DESKTOP_IDENTITY_KEY });
      onDone();
    } catch (error) {
      toast.error(errorMessage(error, 'No se pudo guardar tu nombre de usuario. Inténtalo nuevamente.'));
    } finally { setBusy(false); }
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-4">
      <CardDescription>Agrega tu nombre de usuario para que las personas de tus espacios puedan reconocerte.</CardDescription>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="desktop-profile-name">Nombre de usuario</Label>
        <Input id="desktop-profile-name" autoComplete="username" value={displayName} onChange={(event) => setDisplayName(event.target.value)} maxLength={100} />
      </div>
      <Button type="submit" disabled={busy || !displayName.trim()}>{busy ? 'Guardando…' : 'Continuar'}</Button>
    </form>
  );
}

type Server = 'gtm' | 'ga4';
type ConnectionState = 'connected' | 'disconnected' | 'reconnect';
interface GoogleStatus { email: string; anyAccount?: boolean; connections: Record<Server, ConnectionState>; errors?: Partial<Record<Server, string>> }
const SERVERS: Array<{ id: Server; label: string }> = [{ id: 'gtm', label: 'GTM' }, { id: 'ga4', label: 'GA4' }];

/** Mismo acceso que Ajustes → Cuenta de Google, reducido a conectar. */
function GoogleStep({ email, onDone }: { email: string; onDone: () => void }) {
  const status = useQuery({ queryKey: ['google-connection'], queryFn: () => api.get<GoogleStatus>('/google/status'), refetchOnWindowFocus: 'always' });
  const [connecting, setConnecting] = useState<Server | null>(null);

  async function connect(server: Server) {
    setConnecting(server);
    try {
      const { authorizationUrl } = await api.post<{ authorizationUrl: string | null }>('/google/connect', { server });
      if (authorizationUrl) {
        window.open(authorizationUrl, '_blank', 'noopener');
        toast.info('Termina la autorización en el navegador y vuelve aquí.');
      }
      await status.refetch();
    } catch (error) {
      toast.error(errorMessage(error, 'No se pudo iniciar la conexión. Inténtalo nuevamente.'));
    } finally { setConnecting(null); }
  }

  if (status.isPending) return <Skeleton className="h-32 w-full" />;
  if (status.isError) {
    return (
      <div className="flex flex-col gap-3">
        <p className="text-sm text-muted-foreground">No se pudo consultar tu conexión con Google.</p>
        <Button type="button" variant="outline" onClick={() => void status.refetch()}>Reintentar</Button>
        <Button type="button" variant="ghost" onClick={onDone}>Conectar más tarde</Button>
      </div>
    );
  }

  const { connections, anyAccount, errors } = status.data;
  const connected = SERVERS.some((server) => connections[server.id] === 'connected');

  return (
    <div className="flex flex-col gap-4">
      <CardDescription>
        {anyAccount
          ? 'Modo de pruebas: puedes autorizar con cualquier cuenta de Google.'
          : `Autoriza con la cuenta de Google de ${email}, el mismo correo de tu cuenta.`}
      </CardDescription>
      {SERVERS.map((server) => (
        <div key={server.id} className="flex flex-wrap items-center justify-between gap-3">
          <span className="flex items-center gap-2 text-sm font-medium text-foreground">
            {server.label}
            <Badge variant={connections[server.id] === 'connected' ? 'success' : connections[server.id] === 'reconnect' ? 'warning' : 'default'}>
              {connections[server.id] === 'connected' ? 'Conectada' : connections[server.id] === 'reconnect' ? 'Vencida' : 'Desconectada'}
            </Badge>
          </span>
          {connections[server.id] !== 'connected' && (
            <Button type="button" size="sm" variant="outline" aria-label={`${connections[server.id] === 'reconnect' ? 'Reconectar' : 'Conectar'} ${server.label}`} disabled={connecting !== null} onClick={() => void connect(server.id)}>
              Conectar
            </Button>
          )}
          {errors?.[server.id] && connections[server.id] !== 'connected' && (
            <p role="alert" className="w-full break-words text-sm text-destructive">{errors[server.id]}</p>
          )}
        </div>
      ))}
      <p className="text-xs text-muted-foreground">La conexión pasa por Stape, un servicio externo que guarda el acceso a tu cuenta de Google.</p>
      <Button type="button" disabled={!connected} onClick={onDone}>Continuar</Button>
      {!connected && <Button type="button" variant="ghost" onClick={onDone}>Conectar más tarde</Button>}
    </div>
  );
}

function SpaceStep({ onDone }: { onDone: () => void }) {
  const { spaces, select, reload, isLoading, isError } = useDesktopSpaces();
  const { ensureUnlocked, unlockDialog } = useUnlockGate();
  const { account } = useDesktopIdentity();
  const [creating, setCreating] = useState(false);
  const [spaceName, setSpaceName] = useState('');
  const [link, setLink] = useState('');
  const [busy, setBusy] = useState(false);

  async function join(event: React.FormEvent) {
    event.preventDefault();
    if (!link.trim() || busy) return;
    setBusy(true);
    try {
      if (!(await ensureUnlocked())) return;
      const joined = await joinSpace(link.trim(), account?.displayName ?? undefined);
      try {
        await reload();
        await select(joined.space);
      } catch { /* Se elige desde la lista cuando haya conexión. */ }
      toast.success(`Ya eres parte de ${joined.space.name}.`);
      onDone();
    } catch (error) {
      toast.error(errorMessage(error, 'No se pudo aceptar la invitación.'));
    } finally { setBusy(false); }
  }

  async function startCreating(event: React.FormEvent) {
    event.preventDefault();
    if (!spaceName.trim() || busy) return;
    setBusy(true);
    try {
      if (await ensureUnlocked()) setCreating(true);
    } catch (error) {
      toast.error(errorMessage(error, 'No se pudo continuar. Inténtalo nuevamente.'));
    } finally { setBusy(false); }
  }

  if (isLoading) return <Skeleton className="h-32 w-full" />;
  if (isError) {
    return (
      <div className="flex flex-col gap-3">
        <p className="text-sm text-muted-foreground">No se pudieron cargar tus espacios.</p>
        <Button type="button" variant="outline" onClick={() => void reload()}>Reintentar</Button>
      </div>
    );
  }

  // Quien llegó con una invitación ya forma parte de un espacio.
  if (spaces.length > 0) {
    return (
      <div className="flex flex-col gap-4">
        <CardDescription>Ya formas parte de {spaces.length === 1 ? spaces[0]!.name : `${spaces.length} espacios`}. Puedes empezar.</CardDescription>
        <Button type="button" onClick={onDone}>Ir al inicio</Button>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-6">
      <form onSubmit={startCreating} className="flex flex-col gap-3">
        <CardDescription>Crea un espacio para trabajar con otras personas. Se guarda en tu cuenta de Cloudflare.</CardDescription>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="desktop-profile-space">Nombre del espacio</Label>
          <Input id="desktop-profile-space" placeholder="Mi espacio" value={spaceName} onChange={(event) => setSpaceName(event.target.value)} maxLength={80} />
        </div>
        <Button type="submit" disabled={busy || !spaceName.trim()}>Crear espacio</Button>
      </form>
      <div className="flex items-center gap-3 text-xs text-muted-foreground"><span className="h-px flex-1 bg-border" /><span>o</span><span className="h-px flex-1 bg-border" /></div>
      <form onSubmit={join} className="flex flex-col gap-3">
        <CardDescription>Si alguien te invitó, pega el enlace de la invitación.</CardDescription>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="desktop-profile-invitation">Enlace de invitación</Label>
          <Input id="desktop-profile-invitation" autoComplete="off" value={link} onChange={(event) => setLink(event.target.value)} />
        </div>
        <Button type="submit" variant="outline" disabled={busy || !link.trim()}>{busy && link.trim() ? 'Uniendo…' : 'Unirme'}</Button>
      </form>
      {creating && <DesktopWorkspacePicker startOpen startCreating initialName={spaceName} hideTrigger onDismiss={() => setCreating(false)} onCreated={onDone} />}
      {unlockDialog}
    </div>
  );
}
