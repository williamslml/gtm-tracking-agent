'use client';

/** Estado de una palabra de un evento publicado, con su significado al pasar el mouse. */
import { EVENT_STATUS_DESCRIPTION, EVENT_STATUS_LABEL, eventStatusBadgeVariant } from '../lib/event-status';
import type { EventStatus } from '../lib/types';
import { cn } from '../lib/utils';
import { Badge } from './ui/badge';

export function EventStatusBadge({ status, className }: { status: EventStatus; className?: string }) {
  return (
    <Badge
      variant={eventStatusBadgeVariant(status)}
      title={EVENT_STATUS_DESCRIPTION[status]}
      className={cn('min-w-20 justify-center', className)}
    >
      {EVENT_STATUS_LABEL[status]}
    </Badge>
  );
}
