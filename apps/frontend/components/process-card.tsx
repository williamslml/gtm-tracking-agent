'use client';

/**
 * Tarjeta de proceso del chat (diseño en docs/REQUIREMENTS.md, 1.5): estado,
 * pasos realizados, lo que se necesita de la persona y los detalles aparte.
 */
import { useState } from 'react';
import Link from 'next/link';
import { ArrowRight, Check, CheckCircle2, ChevronRight, CircleHelp, Clock, Info, Loader2, Minus, XCircle, type LucideIcon } from 'lucide-react';
import type { ProcessCard as Card, ProcessStatus, StageStatus } from '../lib/process-card';
import { cn } from '../lib/utils';
import { Badge, type BadgeProps } from './ui/badge';
import { Button } from './ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from './ui/dialog';
import { Input } from './ui/input';
import { Textarea } from './ui/textarea';

/** El color de estado queda en la etiqueta; el resto de la tarjeta usa los colores de la marca. */
const STATUS: Record<ProcessStatus, { label: string; badge: BadgeProps['variant']; icon: LucideIcon }> = {
  running: { label: 'En curso', badge: 'default', icon: Loader2 },
  completed: { label: 'Listo', badge: 'primary', icon: CheckCircle2 },
  in_review: { label: 'En revisión', badge: 'info', icon: CircleHelp },
  pending: { label: 'Pendiente', badge: 'warning', icon: Clock },
  rejected: { label: 'Rechazado', badge: 'destructive', icon: XCircle },
};

const BRAND = 'bg-primary-subtle text-primary-subtle-foreground';
/** Cabecera de los popups del producto: icono, título y línea divisoria. */
const POPUP_HEADER = '-mx-6 border-b border-divider px-6 pb-4';

const STAGE: Record<StageStatus, { label: string; icon: LucideIcon; circle: string }> = {
  done: { label: 'Listo', icon: Check, circle: 'bg-primary text-primary-foreground' },
  running: { label: 'En curso', icon: Loader2, circle: BRAND },
  problem: { label: 'Fallido', icon: XCircle, circle: 'bg-destructive-subtle text-destructive-subtle-foreground' },
  pending: { label: 'Pendiente', icon: Clock, circle: 'bg-warning-subtle text-warning-subtle-foreground' },
  skipped: { label: 'Omitido', icon: Minus, circle: 'border border-border text-muted-foreground' },
};

const time = (at: number) => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

function RequestForm({ request, disabled, onReply }: { request: NonNullable<Card['request']>; disabled: boolean; onReply: (text: string) => void }) {
  const [value, setValue] = useState('');
  const send = (event: React.FormEvent) => {
    event.preventDefault();
    const answer = value.trim();
    if (!answer || disabled) return;
    onReply(answer);
    setValue('');
  };

  return (
    <form className="space-y-3" onSubmit={send}>
      {request.items.length > 0 && (
        <ol className="space-y-2">
          {request.items.map((item, index) => (
            <li key={item.title} className="flex gap-2 text-sm">
              <span className="font-semibold text-muted-foreground">{index + 1}.</span>
              <span>
                <span className="font-medium text-foreground">{item.title}</span>
                <span className="block text-muted-foreground">{item.detail}</span>
              </span>
            </li>
          ))}
        </ol>
      )}
      <div className="flex items-end gap-2">
        {request.field === 'url' ? (
          <Input aria-label={request.text} placeholder="https://tusitio.com/pagina" value={value} disabled={disabled} onChange={(event) => setValue(event.target.value)} />
        ) : (
          <Textarea aria-label={request.text} placeholder="Pega aquí la información" value={value} disabled={disabled} onChange={(event) => setValue(event.target.value)} className="min-h-24" />
        )}
        <Button type="submit" size="sm" disabled={disabled || !value.trim()}>
          Enviar
        </Button>
      </div>
    </form>
  );
}

/** Una etapa muestra su estado y nombre; lo que se hizo en ella se abre al pulsarla. */
function StageRow({ stage, state }: { stage: Card['stages'][number]; state: (typeof STAGE)[StageStatus] }) {
  const [open, setOpen] = useState(false);
  const StateIcon = state.icon;
  const expandable = stage.steps.length > 0;
  const heading = (
    <>
      <span className="flex min-w-0 items-center gap-3">
        {/* El icono dice el estado; su nombre queda para lectores de pantalla y al pasar el cursor. */}
        <span title={state.label} className={cn('flex h-5 w-5 shrink-0 items-center justify-center rounded-full', state.circle)}>
          <StateIcon className={cn('h-3 w-3', stage.status === 'running' && 'animate-spin')} aria-hidden="true" />
          <span className="sr-only">{state.label}</span>
        </span>
        <span className="break-words text-left text-sm font-medium text-foreground">
          {stage.label}
          {stage.note && <span className="ml-2 text-xs font-normal text-muted-foreground">{stage.note}</span>}
        </span>
      </span>
      {expandable && <ChevronRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />}
    </>
  );

  if (!expandable) return <div className="flex items-center justify-between gap-3">{heading}</div>;
  return (
    <>
      <button type="button" aria-haspopup="dialog" onClick={() => setOpen(true)} className="flex w-full items-center justify-between gap-3">
        {heading}
      </button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader icon={StateIcon} variant="neutral" className={POPUP_HEADER}>
            <DialogTitle>{stage.label}</DialogTitle>
            <DialogDescription>{state.label}</DialogDescription>
          </DialogHeader>
          <ul className="max-h-[60vh] divide-y divide-border overflow-y-auto rounded-lg border border-border">
            {stage.steps.map((step) => (
              <li key={step.id} className="flex items-center justify-between gap-3 px-4 py-3 text-sm text-foreground">
                <span className="flex min-w-0 items-center gap-2">
                  {/* El estado ya está en la cabecera: solo se marca lo que sigue en curso. */}
                  {!step.done && <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-primary" aria-hidden="true" />}
                  <span className="break-words">{step.label}</span>
                </span>
                {step.at && <span className="shrink-0 text-xs text-muted-foreground">{time(step.at)}</span>}
              </li>
            ))}
          </ul>
        </DialogContent>
      </Dialog>
    </>
  );
}

export function ProcessCard({
  card,
  sentAt,
  actionable,
  onReply,
  onValidate,
  validating = false,
  children,
}: {
  card: Card;
  sentAt?: number;
  /** Solo la última tarjeta admite respuesta. */
  actionable: boolean;
  onReply: (text: string) => void;
  /** Corre la validación del elemento registrado sin salir del chat. */
  onValidate?: (itemId: string) => void;
  validating?: boolean;
  /** Texto del asistente y acciones propias del chat. */
  children?: React.ReactNode;
}) {
  const [showDetails, setShowDetails] = useState(false);
  const [skipPlatforms, setSkipPlatforms] = useState(false);
  const status = STATUS[card.status];
  const Icon = status.icon;
  const validated = card.stages.some((stage) => stage.id === 'qa' && stage.status === 'done');

  return (
    <article data-testid="process-card" aria-label={card.title} className="w-full space-y-4 rounded-xl border-2 border-primary-subtle bg-card p-5 text-card-foreground shadow-sm">
      <header className="flex items-start justify-between gap-3 border-b border-border pb-3">
        <div className="flex min-w-0 items-start gap-3">
          <span aria-hidden="true" className={cn('flex h-8 w-8 shrink-0 items-center justify-center rounded-lg', card.status === 'rejected' ? 'bg-destructive-subtle text-destructive-subtle-foreground' : BRAND)}>
            <Icon className={cn('h-4 w-4', card.status === 'running' && 'animate-spin')} />
          </span>
          <div className="min-w-0">
            <p className="flex flex-wrap items-center gap-x-2">
              <span className="break-words text-sm font-semibold text-foreground">{card.title}</span>
              {sentAt && <span className="text-xs text-muted-foreground">{time(sentAt)}</span>}
            </p>
            {card.summary && <p className="break-words text-xs text-muted-foreground">{card.summary}</p>}
          </div>
        </div>
        <Badge variant={status.badge} className="shrink-0" role="status">
          {status.label}
        </Badge>
      </header>

      {(card.steps.length > 0 || card.status === 'running') && (
        <ol className="space-y-2" aria-label="Flujo del seguimiento">
          {card.stages.map((stage) => {
            const state = STAGE[stage.status];
            return (
              <li key={stage.id} className={cn('rounded-lg border border-border px-3 py-2.5', stage.status === 'pending' || stage.status === 'skipped' ? 'bg-card' : 'bg-muted/50')}>
                <StageRow stage={stage} state={state} />
              </li>
            );
          })}
          {card.status === 'running' && card.steps.every((step) => step.done) && (
            <li className="flex items-center gap-3 rounded-lg border border-dashed border-border px-3 py-2.5 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin text-primary" aria-hidden="true" />
              Pensando en el siguiente paso…
            </li>
          )}
        </ol>
      )}

      {children}

      {(card.question || card.request) && (
        <div className="space-y-3 rounded-lg border border-primary-subtle bg-primary-subtle/30 p-4 text-foreground">
          <p className="text-sm font-medium">{card.question?.text ?? card.request?.text}</p>
          {card.question &&
            (actionable ? (
              <div className="flex flex-wrap gap-2">
                {card.question.options.map((option, index) => (
                  <Button key={option} type="button" size="sm" variant={index === 0 ? 'default' : 'outline'} onClick={() => onReply(option)}>
                    {option}
                  </Button>
                ))}
              </div>
            ) : null)}
          {card.request && actionable && (
            <div className="rounded-lg border border-border bg-card p-3 text-foreground">
              <RequestForm request={card.request} disabled={false} onReply={onReply} />
            </div>
          )}
          {card.question && actionable && (
            <p className="flex items-center gap-1 text-xs">
              <ArrowRight className="h-3 w-3" aria-hidden="true" />
              También puedes responder escribiendo abajo.
            </p>
          )}
        </div>
      )}

      {actionable && !skipPlatforms && card.platformChoices.length > 0 && (
        <div className="space-y-3 rounded-lg border border-primary-subtle bg-primary-subtle/30 p-4 text-foreground">
          <p className="text-sm font-medium">¿Quieres enviar este evento a una plataforma?</p>
          <div className="flex flex-wrap gap-2">
            {card.platformChoices.map((choice) => (
              <Button
                key={choice.alias}
                type="button"
                size="sm"
                onClick={() => onReply(`Envía también este evento a la plataforma con alias "${choice.alias}" y déjalo listo para validar.`)}
              >
                Enviar a {choice.alias}
              </Button>
            ))}
            <Button type="button" size="sm" variant="outline" onClick={() => onReply('Quiero enviar este evento a otra plataforma que no está en la lista.')}>
              Otra plataforma
            </Button>
            <Button type="button" size="sm" variant="outline" onClick={() => setSkipPlatforms(true)}>
              No enviar
            </Button>
          </div>
        </div>
      )}

      {card.readyToValidate && (
        <div className="flex flex-wrap gap-2">
          {!validated && card.validateItemId && onValidate && (
            <Button type="button" size="sm" disabled={validating} onClick={() => onValidate(card.validateItemId!)}>
              {validating ? 'Validando…' : 'Validar'}
            </Button>
          )}
          <Button asChild size="sm" variant={validated ? 'default' : 'outline'}>
            <Link href={validated ? '/approval' : '/pending'}>
              {validated ? 'Ver en Aprobación' : 'Ver en Pendientes'}
              <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
            </Link>
          </Button>
        </div>
      )}

      {card.details.length > 0 && (
        <>
          <button
            type="button"
            onClick={() => setShowDetails(true)}
            className="flex w-full items-center justify-between rounded-lg border border-border bg-muted/50 px-3 py-2.5 text-xs font-semibold text-foreground hover:bg-muted"
          >
            <span className="flex items-center gap-2">
              <Info className="h-3.5 w-3.5" aria-hidden="true" />
              Detalles
            </span>
            <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
          <Dialog open={showDetails} onOpenChange={setShowDetails}>
            <DialogContent className="max-w-md">
              <DialogHeader icon={Info} variant="neutral" className={POPUP_HEADER}>
                <DialogTitle>{card.title}</DialogTitle>
                <DialogDescription>Datos técnicos de este proceso.</DialogDescription>
              </DialogHeader>
              <dl className="max-h-[60vh] space-y-3 overflow-y-auto">
                {card.details.map((detail) => (
                  <div key={detail.label}>
                    <dt className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{detail.label}</dt>
                    <dd className="mt-1 whitespace-pre-wrap break-words rounded-lg border border-border bg-muted px-3 py-2 font-mono text-xs text-foreground">
                      {detail.value}
                    </dd>
                  </div>
                ))}
              </dl>
            </DialogContent>
          </Dialog>
        </>
      )}
    </article>
  );
}
