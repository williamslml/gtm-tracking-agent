'use client';

/** Elegir un evento publicado que dejó de funcionar y pedir al chat que lo corrija. */
import { useState } from 'react';
import { Wrench } from 'lucide-react';
import { repairRequest } from '../lib/conversation-status';
import type { CatalogRow } from '../lib/types';
import { Button } from './ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from './ui/dialog';

export function RepairEvent({ events, onRepair }: { events: ReadonlyArray<CatalogRow>; onRepair: (request: string) => void }) {
  const [open, setOpen] = useState(false);
  if (!events.length) return null;

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button type="button" size="sm" variant="outline">
          <Wrench className="h-3.5 w-3.5" aria-hidden="true" />
          Corregir un evento
        </Button>
      </DialogTrigger>
      <DialogContent className="max-w-md">
        <DialogHeader icon={Wrench} variant="neutral" className="-mx-6 border-b border-divider px-6 pb-4">
          <DialogTitle>Corregir un evento</DialogTitle>
          <DialogDescription>Elige el evento publicado que dejó de funcionar.</DialogDescription>
        </DialogHeader>
        <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border">
          {events.map((event) => (
            <li key={event.id}>
              <button
                type="button"
                className="flex w-full flex-col items-start gap-0.5 px-4 py-3 text-left hover:bg-muted"
                onClick={() => {
                  setOpen(false);
                  onRepair(repairRequest(event));
                }}
              >
                <span className="break-words text-sm font-medium text-foreground">{event.eventName}</span>
                <span className="break-words text-xs text-muted-foreground">{event.tagName}</span>
              </button>
            </li>
          ))}
        </ul>
      </DialogContent>
    </Dialog>
  );
}
