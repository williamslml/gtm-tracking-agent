import { Activity, BookOpen, CheckCircle2, Database, History, ListTodo } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';

/**
 * Fuente única de los links de navegación — usada por el sidebar de escritorio
 * (`ui/components/sidebar.tsx`) y el drawer mobile (`ui/components/mobile-nav.tsx`),
 * para no duplicar el literal. "Chat" y "Ajustes" ya no viven acá: el chat se abre
 * con "Nueva conversación"/historial de Recientes (sidebar) y Ajustes se movió al
 * popover de usuario (`user-menu.tsx`, pedido explícito 2026-09-15).
 */
export const NAV_ITEMS: { label: string; href: string; icon: LucideIcon }[] = [
  { label: 'Pendientes', href: '/pending', icon: ListTodo },
  { label: 'Aprobación', href: '/approval', icon: CheckCircle2 },
  { label: 'Catálogo', href: '/catalog', icon: Database },
  { label: 'Knowledge', href: '/knowledge', icon: BookOpen },
  { label: 'Monitoreo', href: '/monitoring', icon: Activity },
  { label: 'Historial', href: '/history', icon: History },
];

/**
 * Los links de navegación preservan la selección de propiedades activas
 * (`?properties=`) al cambiar de pantalla — bug real: el sidebar navegaba con
 * `href` pelado, la URL perdía el param y `useActiveProperties()` caía al
 * fallback de 1 sola propiedad al llegar a la pantalla nueva. `null`/vacío
 * (sin selección propia en la URL) deja el href igual; el fallback de
 * `useActiveProperties` reusa el mismo criterio.
 */
export function withPropertiesQuery(href: string, propertiesQuery: string | null | undefined): string {
  if (!propertiesQuery) return href;
  const separator = href.includes('?') ? '&' : '?';
  return `${href}${separator}properties=${encodeURIComponent(propertiesQuery)}`;
}

/** Mapea un `href` de NAV_ITEMS a su cantidad del badge (useSidebarBadgeCounts) — compartido por sidebar.tsx y mobile-nav.tsx para no duplicar el mapeo. Los demás links no tienen badge. */
export function badgeCountForNavItem(
  href: string,
  counts: { pendingCount: number; approvalCount: number; catalogFailedCount?: number }
): number {
  if (href === '/pending') return counts.pendingCount;
  if (href === '/approval') return counts.approvalCount;
  // Aviso dentro de la app: eventos publicados que fallaron en la validación en vivo.
  if (href === '/catalog') return counts.catalogFailedCount ?? 0;
  return 0;
}
