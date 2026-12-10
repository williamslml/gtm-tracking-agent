/**
 * Una conversación termina cuando todo lo que registró quedó publicado. Se puede
 * reabrir para corregir, y vuelve a cerrarse con la siguiente publicación.
 */
import { isDynamicToolPart } from './manual-pick-tool-result';
import type { CatalogRow } from './types';

const REGISTERED_TOOL = 'gtm_register_pending_item';

type Message = { parts: unknown[]; metadata?: { stepTimes?: Record<string, number> } };

export interface RegisteredEntity {
  name: string;
  /** Cuándo se registró, si se conoce. */
  at: number;
}

const plain = (name: string) => name.replace(/^\[Agent\]\s*/i, '').trim().toLocaleLowerCase('es');

export function registeredEntities(messages: ReadonlyArray<Message>): RegisteredEntity[] {
  const found = new Map<string, RegisteredEntity>();
  for (const message of messages) {
    for (const part of message.parts.filter(isDynamicToolPart)) {
      if (part.toolName !== REGISTERED_TOOL || part.state !== 'output-available') continue;
      if ((part.output as { isError?: boolean } | undefined)?.isError) continue;
      const name = (part.input as { entity?: { entityName?: unknown } } | undefined)?.entity?.entityName;
      if (typeof name === 'string') found.set(plain(name), { name, at: message.metadata?.stepTimes?.[part.toolCallId] ?? 0 });
    }
  }
  return [...found.values()];
}

export function isPublishedConversation(messages: ReadonlyArray<Message>, catalog: ReadonlyArray<CatalogRow>, reopenedAt = 0): boolean {
  const registered = registeredEntities(messages);
  if (!registered.length) return false;
  return registered.every((entity) =>
    catalog.some(
      (row) =>
        row.status === 'active' &&
        plain(row.tagName) === plain(entity.name) &&
        // Una publicación anterior al último registro (o a la reapertura) no la cierra.
        Date.parse(row.publishedAt) >= Math.max(entity.at, reopenedAt)
    )
  );
}

export function repairRequest(row: Pick<CatalogRow, 'eventName' | 'tagName' | 'triggerName'>): string {
  return `El evento "${row.eventName}" dejó de funcionar (etiqueta "${row.tagName}", activación "${row.triggerName}"). Revisa en la página si el elemento cambió, corrige lo necesario y regístralo para validar. No publiques.`;
}
