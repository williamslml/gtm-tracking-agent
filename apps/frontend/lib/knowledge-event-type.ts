import type { KnowledgeEventProtectionLevel } from '../hooks/use-knowledge';

/**
 * Español neutro, sin términos en inglés — "Ecommerce" es la única
 * excepción, ya se usa así en toda la guía/el proyecto. Exclusivo de
 * eventos: los parámetros nunca se clasifican así (pedido explícito).
 * Compartido entre `knowledge-panel.tsx` y `chat-first-message-form.tsx`
 * (antes vivía duplicado como módulo local de knowledge-panel.tsx).
 */
export const EVENT_PROTECTION_LABEL: Record<KnowledgeEventProtectionLevel, string> = {
  custom: 'Personalizado',
  standard: 'Estándar',
  ecommerce: 'Ecommerce',
};
