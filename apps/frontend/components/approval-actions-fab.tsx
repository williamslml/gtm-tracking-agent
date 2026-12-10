'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { MessageSquareWarning, Rocket } from 'lucide-react';
import { useRejectWorkspace } from '../hooks/use-rejections';
import { Button } from './ui/button';
import { Textarea } from './ui/textarea';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from './ui/dialog';

/**
 * FAB "Acciones" de Aprobación — mismo patrón que el FAB "Ejecutar" de
 * Pendientes (plantilla-ui-pendientes.htm): un botón flotante que abre un
 * diálogo con las 2 acciones posibles: aprobar+publicar o rechazar/pedir
 * ajustes. El rechazo no publica nada ni toca approval_records, solo deja
 * constancia del motivo (src/approval/rejections.ts) y manda a Pendientes.
 * "Publicar" delega en onApprove: el panel abre su popup de
 * confirmación (PublishConfirmDialog, "solo pasan los aprobados").
 */
export function ApprovalActionsFab({
  propertyAlias,
  workspaceId,
  disabled,
  disabledTitle,
  selectedIds = [],
  onApprove,
}: {
  propertyAlias: string | null;
  workspaceId: string;
  disabled?: boolean;
  disabledTitle?: string;
  /** Selección por checkbox del panel — sin selección publica/rechaza todo el workspace. */
  selectedIds?: string[];
  onApprove: () => void;
}) {
  const router = useRouter();
  const reject = useRejectWorkspace(propertyAlias);
  const [open, setOpen] = useState(false);
  const [step, setStep] = useState<'menu' | 'reject'>('menu');
  const [note, setNote] = useState('');
  const hasSelection = selectedIds.length > 0;

  function handleOpen() {
    reject.reset();
    setNote('');
    setStep('menu');
    setOpen(true);
  }

  function handleApprove() {
    setOpen(false);
    onApprove();
  }

  function handleConfirmReject() {
    reject.mutate(
      {
        workspaceId,
        // Sin llaves con undefined sueltas: mismo estilo condicional que la
        // creación de versión (ver use-approval.ts), para que el body sea
        // exactamente lo que el backend espera en cada caso.
        ...(note.trim() ? { note: note.trim() } : {}),
        // Solo los seleccionados quedan rechazados; sin selección, el workspace completo.
        ...(hasSelection ? { itemIds: selectedIds } : {}),
      },
      {
        onSuccess: () => {
          toast.info('Quedó registrado. Puedes seguir ajustando en Pendientes.');
          setOpen(false);
          router.push('/pending');
        },
        onError: (error) => toast.error(error instanceof Error ? error.message : 'No se pudo registrar el rechazo.'),
      }
    );
  }

  return (
    <>
      <Button
        onClick={handleOpen}
        disabled={disabled}
        title={disabledTitle}
        className="fixed bottom-9 right-8 h-auto gap-2 rounded-full px-5 py-3 shadow-lg sm:right-12"
      >
        <Rocket className="h-4 w-4" aria-hidden="true" />
        Acciones
      </Button>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-md">
          {step === 'menu' ? (
            <>
              <DialogHeader icon={Rocket} variant="neutral">
                <DialogTitle>Acciones</DialogTitle>
                <DialogDescription>
                  {hasSelection
                    ? `Se publican solo los ${selectedIds.length} marcados. Los demás tags con cambios quedan en pausa y pueden ir en otra publicación. Las eliminaciones y los cambios de triggers y variables se incluyen siempre.`
                    : 'Elige cómo seguir con esta publicación pendiente.'}
                </DialogDescription>
              </DialogHeader>
              <div className="flex flex-col gap-2">
                <Button onClick={handleApprove} className="w-full">
                  <Rocket className="h-4 w-4" aria-hidden="true" />
                  {hasSelection ? `Publicar seleccionados (${selectedIds.length})` : 'Publicar'}
                </Button>
                <Button variant="outline" onClick={() => setStep('reject')} className="w-full">
                  <MessageSquareWarning className="h-4 w-4" aria-hidden="true" />
                  {hasSelection ? `Rechazar seleccionados (${selectedIds.length})` : 'Rechazar'}
                </Button>
              </div>
            </>
          ) : (
            <>
              <DialogHeader icon={MessageSquareWarning} variant="neutral">
                <DialogTitle>¿Qué ajuste hace falta?</DialogTitle>
                <DialogDescription>
                  {hasSelection
                    ? `Solo los ${selectedIds.length} seleccionados quedan rechazados. Esto no publica nada, solo deja constancia del motivo.`
                    : 'Esto no publica nada, solo deja constancia del motivo.'}
                </DialogDescription>
              </DialogHeader>
              <Textarea
                placeholder="Opcional, por ejemplo: falta el parámetro de moneda"
                value={note}
                onChange={(event) => setNote(event.target.value)}
              />
              <div className="mt-4 flex justify-end gap-2">
                <Button variant="ghost" onClick={() => setStep('menu')} disabled={reject.isPending}>
                  Volver
                </Button>
                <Button onClick={handleConfirmReject} disabled={reject.isPending}>
                  {reject.isPending ? 'Registrando…' : 'Confirmar'}
                </Button>
              </div>
            </>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}