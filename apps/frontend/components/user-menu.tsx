'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { useQueryClient } from '@tanstack/react-query';
import { LogOut, Settings, UserRound } from 'lucide-react';
import { authClient } from '../lib/auth-client';
import { toast } from 'sonner';
import { useDesktopIdentity } from '../hooks/use-desktop-identity';
import { signOut as signOutDesktop } from '../lib/desktop-identity';
import { clearSessionData } from '../lib/session-data';
import { DEMO_MODE_ALLOWED_EMAIL } from '../lib/demo-mode';
import { useCurrentUser } from '../hooks/use-current-user';
import { useDemoMode } from '../hooks/use-demo-mode';
import { resetDemoData } from '../lib/demo-data';
import { ThemeToggle } from './theme-toggle';
import { Popover, PopoverContent, PopoverTrigger } from './ui/popover';
import { Switch } from './ui/switch';

/**
 * Bloque de usuario al pie del sidebar (pedido explícito, ver
 * Sidebar-plantilla.htm) — reemplaza a la vieja tab "Cuenta" de Ajustes.
 * Botón con avatar+nombre+email que abre un popover con el toggle de tema,
 * el switch de sandbox, el link a "Mi cuenta" (`account-panel.tsx` — la
 * cuenta de Google del login, separada de la conexión de GTM que vive en
 * Ajustes), el link a Ajustes, y "Cerrar sesión", en vez de vivir como una
 * sección más de settings-panel.tsx. (Ajustes se movió acá el 2026-09-15,
 * pedido explícito del usuario.)
 */
export function UserMenu() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { email, name, username } = useCurrentUser();
  const { isDemoMode, setDemoMode, canUseDemoMode } = useDemoMode();
  const [isOpen, setIsOpen] = useState(false);

  async function handleSignOut() {
    setDemoMode(false);
    await authClient.signOut();
    clearSessionData(queryClient);
    router.replace('/login');
  }

  function handleDemoModeChange(next: boolean) {
    if (next) resetDemoData();
    setDemoMode(next);
    queryClient.clear();
  }

  if (!email) return null;

  const displayName = name || username || email;
  const initial = displayName.charAt(0).toUpperCase();

  return (
    <Popover open={isOpen} onOpenChange={setIsOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          data-testid="user-menu-trigger"
          className="flex w-full items-center justify-between gap-2 rounded-lg p-2 text-left transition-colors hover:bg-muted"
        >
          <span className="flex min-w-0 items-center gap-2.5">
            <span
              aria-hidden="true"
              className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-primary/25 to-primary/10 text-xs font-semibold text-primary"
            >
              {initial}
            </span>
            <span className="min-w-0 truncate">
              <span data-testid="current-user-name" className="block truncate text-xs font-semibold text-foreground">
                {displayName}
              </span>
              <span data-testid="current-user-email" className="block truncate text-[0.7rem] text-muted-foreground">
                {email}
              </span>
            </span>
          </span>
        </button>
      </PopoverTrigger>
      <PopoverContent side="top" align="start">
        <div className="mb-2 flex w-full items-center justify-between rounded-lg bg-muted p-1.5">
          <span className="pl-2 text-xs font-medium text-muted-foreground">Tema</span>
          <ThemeToggle />
        </div>
        {canUseDemoMode && (
          <div className="mb-2 flex w-full items-center justify-between rounded-lg bg-muted p-1.5 pl-3">
            <span className="text-xs font-medium text-muted-foreground">Sandbox</span>
            <Switch checked={isDemoMode} onCheckedChange={handleDemoModeChange} aria-label="Sandbox" />
          </div>
        )}
        <Link
          href="/account"
          onClick={() => setIsOpen(false)}
          className="mb-2 flex w-full items-center justify-between rounded-lg bg-muted p-1.5 pl-3"
        >
          <span className="text-xs font-medium text-muted-foreground">Mi cuenta</span>
          <UserRound className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
        </Link>
        <Link
          href="/settings"
          onClick={() => setIsOpen(false)}
          className="mb-2 flex w-full items-center justify-between rounded-lg bg-muted p-1.5 pl-3"
        >
          <span className="text-xs font-medium text-muted-foreground">Ajustes</span>
          <Settings className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
        </Link>
        <button
          type="button"
          onClick={handleSignOut}
          className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-xs font-medium text-destructive transition-colors hover:bg-destructive/10"
        >
          <LogOut className="h-4 w-4" />
          Cerrar sesión
        </button>
      </PopoverContent>
    </Popover>
  );
}

/** Presentación idéntica al menú original, conectada a la cuenta de la app de escritorio. */
export function DesktopUserMenu() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { account } = useDesktopIdentity();
  const { isDemoMode, setDemoMode } = useDemoMode();
  const [isOpen, setIsOpen] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const email = account?.email ?? '';
  const displayName = account?.displayName || email;
  const canUseDemoMode = email.toLowerCase() === DEMO_MODE_ALLOWED_EMAIL;

  async function handleSignOut() {
    if (signingOut) return;
    setSigningOut(true);
    try {
      await signOutDesktop();
    } catch {
      toast.error('No se pudo cerrar la sesión. Revisa tu conexión e inténtalo nuevamente.');
      setSigningOut(false);
      return;
    }
    setDemoMode(false);
    clearSessionData(queryClient);
    router.replace('/login');
  }

  function handleDemoModeChange(next: boolean) {
    if (next) resetDemoData();
    setDemoMode(next);
    queryClient.clear();
  }

  if (!email) return null;
  const initial = displayName.charAt(0).toUpperCase();

  return (
    <Popover open={isOpen} onOpenChange={setIsOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          data-testid="user-menu-trigger"
          className="flex w-full items-center justify-between gap-2 rounded-lg p-2 text-left transition-colors hover:bg-muted"
        >
          <span className="flex min-w-0 items-center gap-2.5">
            <span aria-hidden="true" className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-primary/25 to-primary/10 text-xs font-semibold text-primary">
              {initial}
            </span>
            <span className="min-w-0 truncate">
              <span data-testid="current-user-name" className="block truncate text-xs font-semibold text-foreground">{displayName}</span>
              <span data-testid="current-user-email" className="block truncate text-[0.7rem] text-muted-foreground">{email}</span>
            </span>
          </span>
        </button>
      </PopoverTrigger>
      <PopoverContent side="top" align="start">
        <div className="mb-2 flex w-full items-center justify-between rounded-lg bg-muted p-1.5">
          <span className="pl-2 text-xs font-medium text-muted-foreground">Tema</span>
          <ThemeToggle />
        </div>
        {canUseDemoMode && (
          <div className="mb-2 flex w-full items-center justify-between rounded-lg bg-muted p-1.5 pl-3">
            <span className="text-xs font-medium text-muted-foreground">Sandbox</span>
            <Switch checked={isDemoMode} onCheckedChange={handleDemoModeChange} aria-label="Sandbox" />
          </div>
        )}
        <Link href="/account" onClick={() => setIsOpen(false)} className="mb-2 flex w-full items-center justify-between rounded-lg bg-muted p-1.5 pl-3">
          <span className="text-xs font-medium text-muted-foreground">Mi cuenta</span>
          <UserRound className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
        </Link>
        <Link href="/settings" onClick={() => setIsOpen(false)} className="mb-2 flex w-full items-center justify-between rounded-lg bg-muted p-1.5 pl-3">
          <span className="text-xs font-medium text-muted-foreground">Ajustes</span>
          <Settings className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
        </Link>
        <button type="button" disabled={signingOut} onClick={() => void handleSignOut()} className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-xs font-medium text-destructive transition-colors hover:bg-destructive/10 disabled:opacity-50">
          <LogOut className="h-4 w-4" />
          Cerrar sesión
        </button>
      </PopoverContent>
    </Popover>
  );
}
