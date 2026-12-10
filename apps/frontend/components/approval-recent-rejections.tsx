'use client';

/**
 * Columna de Aprobación con los últimos ajustes pedidos (rechazos) de la propiedad.
 */
import { MessageSquareText } from 'lucide-react';
import { formatDate } from '../lib/catalog-format';
import type { Rejection } from '../lib/types';
import { Card } from './ui/card';

export function RecentRejectionsAside({
  rejections,
  showPropertyAlias,
}: {
  rejections: Rejection[];
  showPropertyAlias: boolean;
}) {
  return (
    <aside aria-labelledby={rejections.length > 0 ? 'approval-rejections-title' : undefined} className="flex flex-col gap-4 xl:sticky xl:top-6">
      {rejections.length > 0 && (
        <div className="flex flex-col gap-2">
          <h2 id="approval-rejections-title" className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            Ajustes pedidos anteriormente
          </h2>
          <div className="flex flex-col gap-2">
            {rejections.slice(0, 3).map((rejection) => (
              <Card key={rejection.id} className="flex items-start gap-2.5 p-3 text-sm">
                <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-muted">
                  <MessageSquareText className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
                </div>
                <div className="flex min-w-0 flex-col">
                  <span className="text-xs text-muted-foreground">
                    {showPropertyAlias && `${rejection.propertyAlias} · `}
                    {formatDate(rejection.rejectedAt)} por {rejection.rejectedBy}
                  </span>
                  {rejection.note && <p>{rejection.note}</p>}
                </div>
              </Card>
            ))}
          </div>
        </div>
      )}
    </aside>
  );
}
