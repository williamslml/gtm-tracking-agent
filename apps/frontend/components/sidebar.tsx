'use client';

import { Suspense, useEffect } from 'react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { MessageSquarePlus } from 'lucide-react';
import { cn } from '../lib/utils';
import { NAV_ITEMS, badgeCountForNavItem, withPropertiesQuery } from '../lib/nav-items';
import { useDemoMode } from '../hooks/use-demo-mode';
import { useSidebarBadgeCounts } from '../hooks/use-sidebar-badge-counts';
import { startNewConversation, openConversation, setConversationOwner } from '../lib/chat-conversations';
import { useCurrentUser } from '../hooks/use-current-user';
import { WorkspacePicker } from './workspace-picker';
import { DesktopWorkspacePicker } from './desktop-workspace-picker';
import { ChatRecents } from './chat-recents';
import { DesktopUserMenu, UserMenu } from './user-menu';
import { Badge } from './ui/badge';

/**
 * Navegación lateral entre las pantallas del producto. Oculto bajo `md`
 * (768px) — en mobile la navegación vive en el drawer de
 * ui/components/mobile-nav.tsx, que lee la misma fuente de NAV_ITEMS.
 */
function NavLink({
  item,
  active,
  onClick,
  propertiesQuery,
  count,
}: {
  item: (typeof NAV_ITEMS)[number];
  active: boolean;
  onClick?: () => void;
  propertiesQuery: string;
  count: number;
}) {
  const Icon = item.icon;
  return (
    <Link
      href={withPropertiesQuery(item.href, propertiesQuery)}
      onClick={onClick}
      aria-current={active ? 'page' : undefined}
      className={cn(
        'flex items-center gap-2.5 rounded-lg border-l-2 py-2 pl-2.5 pr-3 text-sm transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
        active ? 'border-primary bg-primary/10 font-medium text-primary' : 'border-transparent text-muted-foreground'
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
}

/** Los links viven en su propio borde de Suspense porque leen `?properties=` (`useSearchParams`), mismo criterio que WorkspacePicker. */
function SidebarNavLinks({ pathname }: { pathname: string }) {
  const router = useRouter();
  const propertiesQuery = useSearchParams().get('properties') ?? '';
  const badgeCounts = useSidebarBadgeCounts();
  return (
    <>
      {/* Acción principal de la app: botón propio arriba de la navegación, no un link más de la lista. */}
      <button
        type="button"
        data-testid="new-conversation-button"
        onClick={() => {
          startNewConversation();
          router.push('/');
        }}
        className="flex items-center gap-2.5 rounded-lg border border-border bg-card px-3 py-2 text-sm font-medium text-foreground shadow-sm transition-all hover:bg-muted hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <MessageSquarePlus className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
        Nueva conversación
      </button>
      <div className="flex flex-col gap-1">
        <span className="px-2.5 pb-1 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
          Trabajo
        </span>
        {NAV_ITEMS.map((item) => (
          <NavLink
            key={item.label}
            item={item}
            active={pathname === item.href}
            propertiesQuery={propertiesQuery}
            count={badgeCountForNavItem(item.href, badgeCounts)}
          />
        ))}
      </div>
      <div className="flex flex-col gap-1">
        <span className="px-2.5 pb-1 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
          Recientes
        </span>
        <ChatRecents
          pathname={pathname}
          onOpenConversation={(id) => {
            openConversation(id);
            router.push('/');
          }}
        />
      </div>
    </>
  );
}

export function Sidebar({ desktopIdentity = false }: { desktopIdentity?: boolean }) {
  const pathname = usePathname();
  const { isDemoMode } = useDemoMode();
  const { userId } = useCurrentUser();
  // «Recientes» muestra el historial de la persona también fuera del chat.
  useEffect(() => {
    if (userId) setConversationOwner(userId);
  }, [userId]);

  return (
    <nav
      id="sidebar"
      data-testid="sidebar"
      aria-label="Navegación principal"
      className="hidden w-64 shrink-0 flex-col justify-between border-r border-border p-4 md:flex"
    >
      <div className="flex flex-col gap-4 overflow-y-auto">
        {isDemoMode && (
          <div
            data-testid="demo-mode-badge"
            className="flex items-center justify-center rounded-lg bg-warning/15 py-1.5 text-[0.65rem] font-semibold uppercase tracking-wide text-warning-subtle-foreground"
          >
            Sandbox
          </div>
        )}
        <Suspense fallback={null}>
          {desktopIdentity && !isDemoMode ? <DesktopWorkspacePicker /> : <WorkspacePicker />}
        </Suspense>
        <Suspense fallback={null}>
          <SidebarNavLinks pathname={pathname} />
        </Suspense>
      </div>
      <div className="-mx-4 border-t border-border px-4 pt-2">
        {desktopIdentity ? <DesktopUserMenu /> : <UserMenu />}
      </div>
    </nav>
  );
}
