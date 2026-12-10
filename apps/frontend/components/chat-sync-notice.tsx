'use client';

import { useEffect } from 'react';
import { dismissChatSyncNotice, startChatSync, syncChatHistory, useChatSyncStatus } from '../lib/chat-sync';
import { Button } from './ui/button';

/**
 * Avisos discretos del historial sincronizado (solo escritorio): si no se pudo
 * sincronizar, o si un restablecimiento de contraseña dejó ilegible el historial
 * anterior. Sin nada que avisar no muestra nada. También arranca la sincronización.
 */
export function ChatSyncNotice() {
  const { failed, notice } = useChatSyncStatus();

  useEffect(() => {
    startChatSync();
  }, []);

  if (notice === 'history_reset') {
    return (
      <div role="status" className="mb-1.5 rounded-lg border border-border bg-muted px-2.5 py-2 text-xs text-muted-foreground">
        <p>Tu contraseña se restableció y el historial guardado antes ya no se puede leer. Las conversaciones de este equipo se conservan.</p>
        <Button type="button" variant="ghost" size="sm" className="mt-1 h-7 px-2" onClick={dismissChatSyncNotice}>
          Entendido
        </Button>
      </div>
    );
  }

  if (!failed) return null;
  return (
    <div role="status" className="mb-1.5 rounded-lg border border-border bg-muted px-2.5 py-2 text-xs text-muted-foreground">
      <p>No se pudo sincronizar tu historial. Se guardó en este equipo.</p>
      <Button type="button" variant="ghost" size="sm" className="mt-1 h-7 px-2" onClick={() => void syncChatHistory()}>
        Reintentar
      </Button>
    </div>
  );
}
