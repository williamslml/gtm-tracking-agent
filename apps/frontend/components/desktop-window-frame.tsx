'use client';

import { useEffect, useState } from 'react';
import { useTheme } from 'next-themes';
import { useRouter } from 'next/navigation';
import { APP_NAME } from '../lib/app-name';
import { isResetLink } from '../lib/desktop-identity';

export function DesktopWindowFrame({ children }: { children: React.ReactNode }) {
  const [isDesktop, setIsDesktop] = useState(false);
  const { resolvedTheme } = useTheme();
  const router = useRouter();

  useEffect(() => {
    setIsDesktop(window.desktopBridge?.isDesktop === true);
  }, []);

  useEffect(() => {
    if (!isDesktop || (resolvedTheme !== 'light' && resolvedTheme !== 'dark')) return;
    window.desktopBridge?.setTitleBarTheme(resolvedTheme);
  }, [isDesktop, resolvedTheme]);

  useEffect(() => {
    if (!isDesktop || !window.desktopBridge) return;
    const desktop = window.desktopBridge;
    let active = true;
    const showInvitation = async () => {
      // Si no se puede leer, la pantalla de la invitación lo vuelve a intentar al abrirla.
      const invitation = await desktop.getPendingInvitation().catch(() => null);
      // Un enlace para restablecer la contraseña se completa en la pantalla de acceso.
      if (active && invitation) router.push(isResetLink(invitation) ? '/login' : '/accept-invitation');
    };
    const unsubscribe = desktop.onInvitationReceived(() => void showInvitation());
    void showInvitation();
    return () => { active = false; unsubscribe(); };
  }, [isDesktop, router]);

  if (!isDesktop) return children;

  return (
    <div className="desktop-window-frame flex h-dvh flex-col overflow-hidden bg-background text-foreground">
      <header className="desktop-titlebar flex h-[38px] shrink-0 items-center gap-2 border-b border-border bg-background px-3 text-xs font-semibold text-foreground">
        <span aria-hidden="true" className="flex size-5 items-center justify-center rounded-md bg-primary text-[10px] font-bold text-primary-foreground">
          {APP_NAME.charAt(0).toUpperCase()}
        </span>
        <span>{APP_NAME}</span>
      </header>
      <div className="min-h-0 flex-1">{children}</div>
    </div>
  );
}
