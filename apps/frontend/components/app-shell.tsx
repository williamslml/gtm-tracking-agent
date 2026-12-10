'use client';

import { Suspense, useEffect, useState } from 'react';
import { usePathname } from 'next/navigation';
import { Sidebar } from './sidebar';
import { MobileNav } from './mobile-nav';
import { AuthGuard } from './auth-guard';
import { OrganizationGuard } from './organization-guard';
import { VerifyEmailBanner } from './verify-email-banner';
import { SdkConnectionNotice } from './sdk-connection-notice';
import { DesktopGuard } from './desktop-guard';
import { SpaceUpdateNotice } from './space-update-notice';
import { Skeleton } from './ui/skeleton';

// Páginas de auth/onboarding que nunca deben mostrar sidebar/switcher — o
// bien no hay sesión todavía (login, accept-invitation, reset-password), o
// bien hay sesión pero todavía no hay organización activa
// (complete-profile — justo la pantalla que resuelve eso, OrganizationGuard
// más abajo redirigiría ahí mismo en loop si no la excluyéramos).
const AUTH_ROUTES = ['/login', '/accept-invitation', '/complete-profile', '/reset-password'];

/**
 * Estructura compartida por las 6 pantallas navegables — sin header (pedido
 * explícito: "todo lo del header debe estar dentro de ajustes"). El selector
 * unificado de organización + propiedades activas (`WorkspacePicker`) y el
 * bloque de usuario (`UserMenu`, tema + cerrar sesión) viven arriba/abajo del
 * todo en `Sidebar` — ya no en Ajustes (pedido explícito, ver
 * Sidebar-plantilla.htm en la raíz del repo). En mobile, donde el sidebar
 * queda oculto, el trigger de `MobileNav` es un botón flotante — nunca una
 * barra de ancho completo, para no reintroducir un header en otra forma.
 */
/** Enlace para saltar la navegación con teclado: invisible hasta que recibe foco. */
const SKIP_LINK_CLASS =
  'sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-50 focus:rounded-lg focus:bg-card focus:px-4 focus:py-2 focus:text-sm focus:font-medium focus:text-foreground focus:shadow-md focus:outline-none focus:ring-2 focus:ring-ring';

export function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  if (AUTH_ROUTES.includes(pathname)) return <>{children}</>;

  return <RuntimeShell>{children}</RuntimeShell>;
}

function RuntimeShell({ children }: { children: React.ReactNode }) {
  const [runtime, setRuntime] = useState<'checking' | 'desktop' | 'web'>('checking');
  useEffect(() => setRuntime(window.desktopBridge?.isDesktop === true ? 'desktop' : 'web'), []);

  if (runtime === 'checking') return <div className="flex h-screen items-center justify-center bg-background p-6"><Skeleton className="h-96 w-full max-w-5xl" /></div>;
  if (runtime === 'desktop') {
    return (
      <DesktopGuard>
        <div className="flex h-full min-w-0 bg-background text-foreground">
          <a href="#main-content" className={SKIP_LINK_CLASS}>
            Saltar al contenido
          </a>
          <Sidebar desktopIdentity />
          <main id="main-content" tabIndex={-1} className="desktop-scrollbar-hidden flex min-w-0 flex-1 flex-col overflow-y-auto focus:outline-none">
            {/* Fijo arriba: el Chat baja el scroll hasta el final y el aviso quedaba fuera de vista. */}
            <div id="space-update-notice" className="sticky top-0 z-30 bg-background pb-2 empty:hidden">
              <SpaceUpdateNotice />
            </div>
            {children}
          </main>
        </div>
      </DesktopGuard>
    );
  }

  return (
    <AuthGuard>
      <OrganizationGuard>
        <div id="app-shell" className="flex h-screen bg-background text-foreground">
          <a href="#main-content" className={SKIP_LINK_CLASS}>
            Saltar al contenido
          </a>
          <Sidebar />
          <div className="fixed left-3 top-3 z-40 md:hidden">
            <div className="rounded-full bg-card shadow-md">
              <MobileNav />
            </div>
          </div>
          <div className="flex flex-1 flex-col overflow-hidden">
            <VerifyEmailBanner />
            <div className="flex flex-1 flex-col overflow-y-auto">
              <Suspense fallback={null}>
                <SdkConnectionNotice />
              </Suspense>
              {/* max-w-6xl (1152px) centraba el contenido como una landing page — gap
                  real de auditoría de diseño: tablas densas (Catálogo) y paneles con
                  varias columnas (Aprobación) quedaban angostos sin necesidad en
                  pantallas anchas. 1600px deja usar el ancho real de un dashboard sin
                  que una fila de texto se estire a lo loco en monitores ultra-wide. */}
              {/* `min-h-0` real: sin esto, un hijo `flex-1` (como chat-panel.tsx) nunca se topa con un límite de altura propio y termina estirando esta columna más allá del viewport — el scroll pasa a la página entera en vez de quedar contenido en el área de mensajes del chat, y cualquier elemento `position: absolute` anclado a esa altura completa (ej. el dock flotante del composer) queda invisible hasta hacer scroll hasta el final. Bug real, expuesto al agregar el dock flotante — bloqueo de flex por default (`min-height: auto`), nunca visible en pantallas simples porque nunca crecían tanto. */}
              <main
                id="main-content"
                tabIndex={-1}
                className="mx-auto flex w-full min-h-0 max-w-[1600px] flex-1 flex-col pt-14 focus:outline-none md:pt-0"
              >
                {children}
              </main>
            </div>
          </div>
        </div>
      </OrganizationGuard>
    </AuthGuard>
  );
}
