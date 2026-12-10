import { Bot } from 'lucide-react';

/**
 * Avatar por mensaje del chat (pedido explícito, ver plantilla de
 * referencia UI-CHAT-PLANTILLA.htm). El del usuario reusa el mismo patrón
 * visual ya usado en `user-menu.tsx` (círculo con degradado de `primary` +
 * inicial) — mismo lenguaje visual en toda la app, en vez de inventar un
 * estilo nuevo solo para esta pantalla.
 */
export function ChatAvatar({ role, userInitial }: { role: 'user' | 'assistant'; userInitial: string }) {
  if (role === 'user') {
    return (
      <span
        aria-hidden="true"
        className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-primary/25 to-primary/10 text-sm font-semibold text-primary"
      >
        {userInitial}
      </span>
    );
  }

  return (
    <span
      aria-hidden="true"
      className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-border bg-muted text-foreground"
    >
      <Bot className="h-4 w-4" aria-hidden="true" />
    </span>
  );
}
