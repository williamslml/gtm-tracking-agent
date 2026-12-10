'use client';

import { Suspense, useState } from 'react';
import Link from 'next/link';
import { usePathname, useSearchParams } from 'next/navigation';
import { Menu, MessageSquarePlus } from 'lucide-react';
import { cn } from '../lib/utils';
import { NAV_ITEMS, badgeCountForNavItem, withPropertiesQuery } from '../lib/nav-items';
import { useSidebarBadgeCounts } from '../hooks/use-sidebar-badge-counts';
import { startNewConversation } from '../lib/chat-conversations';
import { WorkspacePicker } from './workspace-picker';
import { UserMenu } from './user-menu';
import { Separator } from './ui/separator';
import { Sheet, SheetContent, SheetDescription, SheetTitle, SheetTrigger } from './ui/sheet';
import { Badge } from './ui/badge';

/**
 * Botón hamburguesa + drawer, visible solo bajo `md` (ver ui/components/sidebar.tsx,
 * oculto en ese mismo breakpoint). Además de los links de navegación, es
 * donde vive `WorkspacePicker` en mobile — mismo contenido que arriba del
 * todo en el sidebar de escritorio (no hay header en ninguna de las 2
 * versiones, ver app-shell.tsx). Tema, cuenta y Ajustes viven acá abajo del
 * todo (`UserMenu`), igual que en el sidebar de escritorio — pedido explícito,
 * ver Sidebar-plantilla.htm.
 */
/** Los links leen `?properties=` (`useSearchParams`) — propio borde de Suspense, mismo criterio que WorkspacePicker. */
function MobileNavLinks({ pathname, onNavigate }: { pathname: string; onNavigate: () => void }) {
  const propertiesQuery = useSearchParams().get('properties') ?? '';
  const badgeCounts = useSidebarBadgeCounts();
  return (
    <nav aria-label="Navegación principal" className="flex flex-col gap-4">
      <Link
        href={withPropertiesQuery('/', propertiesQuery)}
        onClick={() => {
          startNewConversation();
          onNavigate();
        }}
        className="flex items-center gap-2.5 rounded-lg border-l-2 border-primary bg-primary/10 py-2 pl-2.5 pr-3 text-sm font-medium text-primary"
      >
        <MessageSquarePlus className="h-4 w-4 shrink-0" aria-hidden="true" />
        Nueva conversación
      </Link>
      <div className="flex flex-col gap-1">
        <span className="px-2.5 pb-1 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
          Trabajo
        </span>
        {NAV_ITEMS.map((item) => {
          const active = pathname === item.href;
          const Icon = item.icon;
          const count = badgeCountForNavItem(item.href, badgeCounts);
          return (
            <Link
              key={item.label}
              href={withPropertiesQuery(item.href, propertiesQuery)}
              onClick={onNavigate}
              aria-current={active ? 'page' : undefined}
              className={cn(
                'flex items-center gap-2.5 rounded-lg border-l-2 py-2 pl-2.5 pr-3 text-sm transition-colors hover:bg-muted hover:text-foreground',
                active
                  ? 'border-primary bg-primary/10 font-medium text-primary'
                  : 'border-transparent text-muted-foreground'
              )}
            >
              <Icon className="h-4 w-4 shrink-0" />
              <span className="flex-1 truncate">{item.label}</span>
              {count > 0 && (
                <Badge variant="primary" className="shrink-0 px-1.5 py-0 text-[11px]">
                  {count}
                </Badge>
              )}
            </Link>
          );
        })}
      </div>
    </nav>
  );
}

export function MobileNav() {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);

  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger asChild>
        <button
          type="button"
          data-testid="mobile-nav-trigger"
          aria-label={open ? 'Cerrar menú' : 'Abrir menú'}
          aria-expanded={open}
          className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-md text-foreground hover:bg-muted md:hidden"
        >
          <Menu className="h-5 w-5" />
        </button>
      </SheetTrigger>
      <SheetContent side="left" data-testid="mobile-nav">
        <SheetTitle className="sr-only">Menú de navegación</SheetTitle>
        <SheetDescription className="sr-only">
          Accede a las secciones de la app o cambia de organización o propiedad.
        </SheetDescription>
        <div className="flex flex-col gap-4">
          <div className="px-1">
            <Suspense fallback={null}>
              <WorkspacePicker />
            </Suspense>
          </div>
          <Separator />
          <Suspense fallback={null}>
            <MobileNavLinks pathname={pathname} onNavigate={() => setOpen(false)} />
          </Suspense>
          <Separator />
          <UserMenu />
        </div>
      </SheetContent>
    </Sheet>
  );
}
