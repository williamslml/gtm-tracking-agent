'use client';

import { useState } from 'react';
import { MoreHorizontal, Pencil, Trash2 } from 'lucide-react';
import { cn } from '../lib/utils';
import {
  deleteConversation,
  renameConversation,
  type StoredConversation,
  useConversationStore,
} from '../lib/chat-conversations';
import { ChatSyncNotice } from './chat-sync-notice';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { Popover, PopoverContent, PopoverTrigger } from './ui/popover';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from './ui/dialog';
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogCancel,
  AlertDialogAction,
} from './ui/alert-dialog';

/**
 * Lista "Recientes" del sidebar: todas las conversaciones creadas (una por
 * cada hilo con al menos 1 mensaje, ver lib/chat-conversations.ts) con el
 * editor de 3 puntitos para renombrar y eliminar (pedido explícito del
 * usuario, 2026-09-15, modelo ChatGPT/Gemini). El click en una fila abre esa
 * conversación en el chat.
 */
function ConversationRowMenu({
  conversation,
  onRename,
  onDelete,
}: {
  conversation: StoredConversation;
  onRename: (conversation: StoredConversation) => void;
  onDelete: (conversation: StoredConversation) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={`Opciones de la conversación ${conversation.title}`}
          className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-background hover:text-foreground"
        >
          <MoreHorizontal className="h-4 w-4" aria-hidden="true" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" side="right" className="w-44 p-1.5">
        <button
          type="button"
          onClick={() => {
            setOpen(false);
            onRename(conversation);
          }}
          className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs font-medium text-foreground transition-colors hover:bg-muted"
        >
          <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
          Renombrar
        </button>
        <button
          type="button"
          onClick={() => {
            setOpen(false);
            onDelete(conversation);
          }}
          className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs font-medium text-destructive transition-colors hover:bg-destructive/10"
        >
          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
          Eliminar
        </button>
      </PopoverContent>
    </Popover>
  );
}

export function ChatRecents({
  pathname,
  onOpenConversation,
}: {
  pathname: string;
  onOpenConversation: (id: string) => void;
}) {
  const { conversations, activeConversationId } = useConversationStore();
  const [renaming, setRenaming] = useState<StoredConversation | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [deleting, setDeleting] = useState<StoredConversation | null>(null);

  const sorted = [...conversations].sort((a, b) => b.updatedAt - a.updatedAt);

  if (sorted.length === 0) {
    return (
      <>
        <ChatSyncNotice />
        <p className="px-2.5 py-1 text-xs text-muted-foreground">Sin conversaciones todavía.</p>
      </>
    );
  }

  return (
    <>
      <ChatSyncNotice />
      <ul className="flex flex-col gap-0.5">
        {sorted.map((conversation) => {
          const active = pathname === '/' && activeConversationId === conversation.id;
          return (
            <li key={conversation.id}>
              <div
                className={cn(
                  'flex items-center gap-1 rounded-lg pl-2.5 transition-colors',
                  active
                    ? 'border-l-2 border-primary bg-primary/10 pr-1.5 pl-2 text-primary'
                    : 'border-l-2 border-transparent pr-1.5 text-muted-foreground hover:bg-muted hover:text-foreground'
                )}
              >
                <button
                  type="button"
                  onClick={() => onOpenConversation(conversation.id)}
                  className={cn('min-w-0 flex-1 truncate py-2 pr-1 text-left text-sm', active && 'font-medium')}
                  title={conversation.title}
                >
                  {conversation.title}
                </button>
                <ConversationRowMenu
                  conversation={conversation}
                  onRename={(item) => {
                    setRenaming(item);
                    setRenameValue(item.title);
                  }}
                  onDelete={setDeleting}
                />
              </div>
            </li>
          );
        })}
      </ul>

      <Dialog open={renaming !== null} onOpenChange={(open) => !open && setRenaming(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Renombrar conversación</DialogTitle>
            <DialogDescription>Cambia el nombre con el que aparece en Recientes.</DialogDescription>
          </DialogHeader>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              if (renaming) renameConversation(renaming.id, renameValue);
              setRenaming(null);
            }}
          >
            <Input
              value={renameValue}
              onChange={(event) => setRenameValue(event.target.value)}
              autoFocus
              maxLength={80}
              aria-label="Nombre de la conversación"
            />
            <div className="mt-4 flex justify-end">
              <Button type="submit" size="sm">
                Guardar
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      <AlertDialog open={deleting !== null} onOpenChange={(open) => !open && setDeleting(null)}>
        <AlertDialogContent>
          <AlertDialogHeader icon={Trash2}>
            <AlertDialogTitle>¿Eliminar esta conversación?</AlertDialogTitle>
            <AlertDialogDescription>
              {deleting ? `"${deleting.title}" se borrará de Recientes junto con todo su historial.` : ''}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancelar</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (deleting) deleteConversation(deleting.id);
                setDeleting(null);
              }}
            >
              Eliminar
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}