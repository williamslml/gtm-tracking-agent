'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { ChevronsUpDown, Info } from 'lucide-react';
import { toast } from 'sonner';
import { useQuery } from '@tanstack/react-query';
import { useDesktopSpaces } from '../hooks/use-desktop-spaces';
import { useDesktopIdentity } from '../hooks/use-desktop-identity';
import { useUnlockGate } from './desktop-unlock-dialog';
import {
  connectCloudflare, createSpace, getCloudflareStatus, getSpace,
  type CloudflareStatus, type SpaceReference,
} from '../lib/space-client';
import { cn } from '../lib/utils';
import { SdkVersionPanel } from './sdk-version-panel';
import { SpaceDetectionPanel, type DetectionGate } from './space-detection-panel';
import { Badge } from './ui/badge';
import { Button } from './ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from './ui/dialog';
import { RevealText } from './ui/reveal-text';
import { Input } from './ui/input';
import { Label } from './ui/label';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from './ui/tooltip';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './ui/select';
import { errorMessage as message } from '../lib/error-message';

const roleLabel = (role: 'owner' | 'member') => (role === 'owner' ? 'Propietario' : 'Integrante');

export function DesktopWorkspacePicker({ startOpen = false, startCreating = false, initialName = '', hideTrigger = false, onCreated, onDismiss }: {
  startOpen?: boolean;
  startCreating?: boolean;
  initialName?: string;
  hideTrigger?: boolean;
  onCreated?: (space: SpaceReference) => void;
  onDismiss?: () => void;
} = {}) {
  const router = useRouter();
  const { account: user } = useDesktopIdentity();
  const { ensureUnlocked, unlockDialog } = useUnlockGate();
  const { spaces, selected, select, clear, reload, isLoading, isError } = useDesktopSpaces();
  const [open, setOpen] = useState(startOpen);
  const [busy, setBusy] = useState(false);
  const [showForm, setShowForm] = useState(startCreating);
  const [infoOpen, setInfoOpen] = useState(false);
  const [spaceName, setSpaceName] = useState(initialName);
  const [cloudflare, setCloudflare] = useState<CloudflareStatus | null>(null);
  const [cloudflareError, setCloudflareError] = useState(false);
  const [accountId, setAccountId] = useState('');
  const [loadingAccounts, setLoadingAccounts] = useState(false);
  // Qué encontró la detección en la cuenta de Cloudflare: gobierna el botón «Crear espacio».
  const [gate, setGate] = useState<DetectionGate>({ canCreate: false, allowAnother: false });

  const details = useQuery({
    queryKey: ['space-details', user?.id, selected?.key],
    queryFn: () => getSpace(selected!),
    enabled: open && !!selected && !!user,
    retry: false,
    staleTime: 0,
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });

  async function loadCloudflare(load: () => Promise<CloudflareStatus>) {
    setLoadingAccounts(true);
    setCloudflareError(false);
    try {
      const status = await load();
      setCloudflare(status);
      setAccountId(status.accounts.length === 1 ? status.accounts[0]!.id : '');
    } catch (error) {
      setCloudflareError(true);
      toast.error(message(error, 'No se pudo consultar Cloudflare.'));
    } finally { setLoadingAccounts(false); }
  }

  useEffect(() => {
    if (showForm && window.desktopBridge && user) void loadCloudflare(getCloudflareStatus);
  }, [showForm, user]);

  useEffect(() => {
    const url = new URL(window.location.href);
    if (url.searchParams.get('createSpace') !== '1') return;
    setOpen(true);
    setShowForm(true);
    url.searchParams.delete('createSpace');
    window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`);
  }, []);

  async function choose(space: SpaceReference) {
    setBusy(true);
    try { await select(space); }
    catch (error) {
      // Un fallo de red no debe soltar el espacio activo; perder el acceso sí.
      if (selected?.key === space.key && (error as { code?: string }).code === 'access_revoked') clear();
      toast.error(message(error, 'No se pudo seleccionar el espacio.'));
    }
    finally { setBusy(false); }
  }

  const account = cloudflare?.accounts.find((candidate) => candidate.id === accountId);

  async function create(event: React.FormEvent) {
    event.preventDefault();
    if (!user || !spaceName.trim() || !account || busy || !gate.canCreate) return;
    setBusy(true);
    try {
      // Tras reiniciar la app, crear el espacio necesita confirmar la contraseña.
      if (!(await ensureUnlocked())) return;
      const created = await createSpace({ name: spaceName.trim(), accountId: account.id, displayName: user.displayName ?? user.email, allowAnother: gate.allowAnother });
      setSpaceName('');
      setShowForm(false);
      await reload();
      try {
        await select(created);
        toast.success('El espacio está disponible.');
      } catch {
        toast.info('El espacio se creó. Elígelo en la lista cuando tengas conexión.');
      }
      onCreated?.(created);
    } catch (error) {
      toast.error(message(error, 'No se pudo crear el espacio.'));
    }
    finally { setBusy(false); }
  }

  /** Un espacio que ya existía en la cuenta (entrar, actualizar o retomar) queda disponible en este equipo. */
  async function adopt(space: SpaceReference) {
    setSpaceName('');
    setShowForm(false);
    await reload();
    try {
      await select(space);
      toast.success('El espacio está disponible.');
    } catch {
      toast.info('El espacio quedó en este equipo. Elígelo en la lista cuando tengas conexión.');
    }
    onCreated?.(space);
  }

  return <>
    {!hideTrigger && <button type="button" onClick={() => setOpen(true)} className="flex w-full items-center justify-between gap-2 rounded-lg border border-border bg-card px-3 py-2 text-left transition-colors hover:border-muted-foreground/40 hover:bg-muted/40">
      <RevealText className="text-xs font-semibold uppercase tracking-wide text-foreground">{selected?.name ?? 'Sin espacio'}</RevealText>
      {selected && <Badge variant="default" className="shrink-0 px-1.5 py-0 text-[0.55rem]">{roleLabel(selected.role)}</Badge>}
      <ChevronsUpDown className="h-4 w-4 shrink-0 text-muted-foreground" />
    </button>}
    <Dialog open={open} onOpenChange={(next) => { if (busy && !next) return; setOpen(next); if (!next) onDismiss?.(); }}>
      <DialogContent className="max-w-4xl p-0">
        <DialogHeader className="mb-0 border-b border-border px-4 py-3.5">
          <DialogTitle>Tus espacios</DialogTitle>
          <DialogDescription className="sr-only">Elige un espacio, consulta sus datos o crea uno nuevo.</DialogDescription>
        </DialogHeader>
        <div className="flex h-[min(70vh,600px)]">
          <div className="w-1/2 overflow-y-auto border-r border-border bg-muted/30 p-4">
            <div className="mb-2 flex items-center justify-between px-2 py-1.5"><span className="text-[0.65rem] font-semibold uppercase tracking-wide text-muted-foreground">Espacios</span><button type="button" aria-expanded={showForm} disabled={busy} onClick={() => setShowForm((current) => !current)} className="text-xs font-semibold text-foreground hover:underline disabled:opacity-50">+ Crear nuevo</button></div>
            {showForm && <form onSubmit={create} className="mb-3 flex flex-col gap-3 rounded-lg border border-border bg-card p-4">
              <div className="flex items-center gap-1.5">
                <Label htmlFor="picker-space-name" className="text-sm">Nombre del espacio</Label>
                <TooltipProvider delayDuration={200}>
                  <Tooltip open={infoOpen} onOpenChange={setInfoOpen}>
                    <TooltipTrigger asChild><button type="button" aria-label="Información sobre la cuenta de Cloudflare" onClick={(event) => { event.preventDefault(); setInfoOpen(true); }} className="text-muted-foreground hover:text-foreground"><Info className="h-3.5 w-3.5" /></button></TooltipTrigger>
                    <TooltipContent>El espacio se guarda en tu cuenta de Cloudflare. Solo la persona propietaria necesita una.</TooltipContent>
                  </Tooltip>
                </TooltipProvider>
              </div>
              <Input id="picker-space-name" autoFocus className="h-10 text-sm" placeholder="Mi espacio" value={spaceName} maxLength={80} disabled={busy} onChange={(event) => setSpaceName(event.target.value)} />
              {loadingAccounts ? <p className="text-sm text-muted-foreground">Consultando Cloudflare…</p>
                : cloudflareError ? <Button type="button" variant="outline" size="default" onClick={() => void loadCloudflare(getCloudflareStatus)}>Reintentar</Button>
                : cloudflare && !cloudflare.connected ? <>
                  <p className="text-sm text-muted-foreground">Conecta tu cuenta de Cloudflare para crear el espacio.</p>
                  <Button type="button" variant="outline" size="default" onClick={() => void loadCloudflare(() => connectCloudflare())}>Conectar Cloudflare</Button>
                </> : cloudflare ? <>
                  <p className="break-all text-sm text-muted-foreground">Sesión de Cloudflare: {cloudflare.email ?? 'sin correo visible'}</p>
                  <Label htmlFor="picker-cloudflare-account" className="text-sm">Cuenta de Cloudflare</Label>
                  <Select value={accountId} onValueChange={setAccountId} disabled={busy || cloudflare.accounts.length === 0}>
                    <SelectTrigger id="picker-cloudflare-account" className="h-10 text-sm"><SelectValue placeholder="Elige una cuenta" /></SelectTrigger>
                    <SelectContent>{cloudflare.accounts.map((item) => <SelectItem key={item.id} value={item.id}>{item.name} ({item.id.slice(-6)})</SelectItem>)}</SelectContent>
                  </Select>
                  {cloudflare.accounts.length === 0 && <p className="text-sm text-muted-foreground">Esta sesión no tiene cuentas disponibles. Usa otra sesión.</p>}
                  {account && <SpaceDetectionPanel key={account.id} accountId={account.id} displayName={user?.displayName ?? user?.email} busy={busy} setBusy={setBusy} ensureUnlocked={ensureUnlocked} onGate={setGate} onSpace={adopt} />}
                  {account && <p className="text-sm text-foreground">El espacio se creará en la cuenta {account.name}.</p>}
                  <button type="button" disabled={busy} onClick={() => void loadCloudflare(() => connectCloudflare(true))} className="self-start text-sm text-muted-foreground underline underline-offset-4 hover:text-foreground disabled:opacity-50">Cerrar esta sesión y usar otra</button>
                </> : null}
              {busy && <p className="text-sm text-muted-foreground">La creación puede tardar unos minutos. No cierres la aplicación.</p>}
              <div className="flex gap-2"><Button type="submit" size="default" disabled={busy || !spaceName.trim() || !account || !gate.canCreate}>{busy ? 'Creando…' : 'Crear espacio'}</Button><Button type="button" variant="ghost" size="default" disabled={busy} onClick={() => { setShowForm(false); setSpaceName(''); }}>Cancelar</Button></div>
            </form>}
            {isLoading ? <p className="px-2 text-xs text-muted-foreground">Cargando espacios…</p> : isError ? <p className="px-2 text-xs text-muted-foreground">No se pudieron cargar los espacios. Usa «Actualizar lista».</p> : spaces.length === 0 ? <p className="px-2 text-xs text-muted-foreground">Todavía no tienes espacios en este equipo. Crea uno o abre un enlace de invitación.</p> : <div className="flex flex-col gap-1.5">{spaces.map((space) => <button key={space.key} type="button" disabled={busy} aria-pressed={selected?.key === space.key} onClick={() => void choose(space)} className={cn('flex w-full items-center gap-2 rounded-lg border px-3 py-2.5 text-left text-xs transition-colors', selected?.key === space.key ? 'border-border bg-card' : 'border-transparent hover:bg-muted')}><span className="min-w-0 flex-1 truncate font-medium">{space.name}</span><Badge variant="default" className="shrink-0 px-1.5 py-0 text-[0.55rem]">{roleLabel(space.role)}</Badge></button>)}</div>}
          </div>
          <div className="flex w-1/2 flex-col overflow-y-auto p-4">
            <div className="mb-2 px-2 py-1.5 text-[0.65rem] font-semibold uppercase tracking-wide text-muted-foreground">Espacio activo</div>
            {!selected ? <p className="px-2 text-xs text-muted-foreground">Elige un espacio para ver sus datos.</p>
              : details.isPending ? <p className="px-2 text-xs text-muted-foreground">Cargando datos…</p>
              : details.isError ? <div className="space-y-2 px-2"><p className="text-xs text-muted-foreground">{message(details.error, 'No se pudo consultar el espacio.')}</p><Button size="sm" variant="outline" onClick={() => void details.refetch()}>Reintentar</Button></div>
              : <div className="space-y-3 px-2 text-xs">
                <p className="text-sm font-semibold text-foreground">{details.data.name}</p>
                <p className="break-all text-muted-foreground">{selected.workerUrl}</p>
                <p className="text-muted-foreground">Tu rol: {roleLabel(details.data.member.role)}</p>
                <p className="text-muted-foreground">{details.data.member.canPublish ? 'Puedes publicar.' : 'No puedes publicar. Pide el permiso a la persona propietaria del espacio.'}</p>
                {user && <SdkVersionPanel uid={user.id} space={selected} />}
                <Button type="button" size="sm" variant="outline" onClick={() => { setOpen(false); onDismiss?.(); router.push('/settings?section=spaces'); }}>Administrar usuarios</Button>
              </div>}
          </div>
        </div>
        {/* Sin botón «Aplicar»: el espacio se activa al elegirlo y la X ya cierra. */}
        <div className="flex items-center justify-between border-t border-border bg-muted/30 px-4 py-3"><Button type="button" size="sm" variant="outline" onClick={() => void reload()}>Actualizar lista</Button></div>
      </DialogContent>
    </Dialog>
    {unlockDialog}
  </>;
}
