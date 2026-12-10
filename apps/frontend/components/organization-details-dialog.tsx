'use client';

import { useState } from 'react';
import { AlertTriangle, Pencil } from 'lucide-react';
import { toast } from 'sonner';
import { useOrganizationDeletion } from '../hooks/use-organization-deletion';
import { useRenameOrganization } from '../hooks/use-rename-organization';
import { authClient } from '../lib/auth-client';
import { ORGANIZATION_ROLE_BADGE_VARIANT, ORGANIZATION_ROLE_LABEL } from '../lib/organization-role';
import type { OrganizationRole } from '../hooks/use-my-organization-roles';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from './ui/alert-dialog';
import { Badge } from './ui/badge';
import { Button } from './ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from './ui/dialog';
import { Input } from './ui/input';

interface OrganizationDetailsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  organizationId: string;
  organizationName: string;
  role: OrganizationRole | undefined;
}

/**
 * Popup de detalle de una organización — absorbe lo que antes era
 * `OrganizationRowActions` (renombrar + eliminar), sacado de la fila
 * principal del selector (`WorkspacePicker`) y movido acá, pedido explícito
 * del rediseño del switcher. Renombrar y eliminar funcionan para cualquier
 * organización de la lista, no solo la activa (pedido explícito) — el
 * servidor verifica el rol `owner` contra ESA organización puntual, ver
 * src/lib/authorize.ts.
 */
export function OrganizationDetailsDialog({
  open,
  onOpenChange,
  organizationId,
  organizationName,
  role,
}: OrganizationDetailsDialogProps) {
  const [renaming, setRenaming] = useState(false);
  const [draftName, setDraftName] = useState(organizationName);
  const { rename, isPending: isRenaming } = useRenameOrganization();
  const { status, requestDeletion, cancelDeletion } = useOrganizationDeletion(organizationId);

  const canRename = role === 'owner' || role === 'admin';
  const canDelete = role === 'owner';

  async function handleRename(event: React.FormEvent) {
    event.preventDefault();
    if (!draftName.trim() || isRenaming) return;
    const result = await rename(organizationId, draftName.trim());
    if ('error' in result) {
      toast.error(result.error);
      return;
    }
    toast.success(`Ahora se llama "${draftName.trim()}".`);
    setRenaming(false);
  }

  async function handleDelete() {
    let result: Awaited<ReturnType<typeof requestDeletion.mutateAsync>>;
    try {
      result = await requestDeletion.mutateAsync();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'No se pudo eliminar la organización. Inténtalo nuevamente.');
      return;
    }
    onOpenChange(false);
    if (result.deleted) {
      authClient.$store.notify('$listOrg');
      authClient.$store.notify('$activeOrgSignal');
      authClient.$store.notify('$sessionSignal');
      toast.success(`"${organizationName}" se eliminó.`);
      return;
    }
    const revokeFailed = result.revokeFailures.length > 0;
    toast.success(
      `"${organizationName}" se eliminará en ${result.daysUntilDeletion} días.` +
        (revokeFailed ? ' No se pudo revocar el acceso en GTM de algunas propiedades.' : '')
    );
  }

  async function handleCancelDeletion() {
    try {
      await cancelDeletion.mutateAsync();
      toast.success(`Se canceló la eliminación de "${organizationName}".`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'No se pudo cancelar la eliminación. Inténtalo nuevamente.');
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        onOpenChange(next);
        if (!next) {
          setRenaming(false);
          setDraftName(organizationName);
        }
      }}
    >
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>Detalles de la organización</DialogTitle>
        </DialogHeader>
        <DialogDescription className="sr-only">
          Rol, integrantes y opciones de esta organización, incluyendo renombrar o eliminarla.
        </DialogDescription>

        <div className="flex flex-col gap-4">
          {renaming ? (
            <form onSubmit={handleRename} className="flex items-center gap-1.5">
              <Input
                autoFocus
                className="h-8 text-sm"
                value={draftName}
                onChange={(event) => setDraftName(event.target.value)}
              />
              <Button type="submit" size="sm" disabled={!draftName.trim() || isRenaming}>
                Guardar
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => {
                  setRenaming(false);
                  setDraftName(organizationName);
                }}
              >
                Cancelar
              </Button>
            </form>
          ) : (
            <div className="flex items-center justify-between gap-2">
              <span className="flex min-w-0 items-center gap-2 text-sm font-semibold text-foreground">
                <span className="truncate">{organizationName}</span>
                {role && (
                  <Badge
                    variant={ORGANIZATION_ROLE_BADGE_VARIANT[role]}
                    className="shrink-0 px-1.5 py-0 text-[0.55rem] uppercase tracking-wide"
                  >
                    {ORGANIZATION_ROLE_LABEL[role]}
                  </Badge>
                )}
              </span>
              {canRename && (
                <button
                  type="button"
                  aria-label="Cambiar nombre"
                  onClick={() => setRenaming(true)}
                  className="flex shrink-0 items-center gap-1 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
                >
                  <Pencil className="h-3.5 w-3.5" /> Cambiar nombre
                </button>
              )}
            </div>
          )}

          {status?.pendingDeletion ? (
            <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
              <span>Se eliminará en {status.daysUntilDeletion} días.</span>
              {/* Solo quien puede eliminarla puede cancelarlo: al resto el servidor se lo rechaza. */}
              {canDelete && (
                <button
                  type="button"
                  onClick={handleCancelDeletion}
                  disabled={cancelDeletion.isPending}
                  className="font-semibold text-foreground hover:underline disabled:opacity-50"
                >
                  Cancelar eliminación
                </button>
              )}
            </div>
          ) : canDelete ? (
            <AlertDialog>
              <AlertDialogTrigger asChild>
                <Button
                  type="button"
                  variant="outline"
                  className="w-fit self-start text-destructive hover:text-destructive"
                >
                  Eliminar organización
                </Button>
              </AlertDialogTrigger>
              <AlertDialogContent>
                <AlertDialogHeader icon={AlertTriangle}>
                  <AlertDialogTitle>¿Eliminar &quot;{organizationName}&quot;?</AlertDialogTitle>
                  {status && status.propertyCount === 0 ? (
                    <AlertDialogDescription>
                      Esta organización no tiene ninguna propiedad conectada. Se elimina de inmediato y no se puede
                      deshacer.
                    </AlertDialogDescription>
                  ) : (
                    <>
                      <AlertDialogDescription>
                        Esta organización tiene {status?.propertyCount ?? 0}{' '}
                        {status?.propertyCount === 1 ? 'propiedad' : 'propiedades'}. Al programar su eliminación
                        ocurrirá lo siguiente:
                      </AlertDialogDescription>
                      <ul className="flex flex-col gap-1.5 text-sm text-muted-foreground">
                        <li>
                          <strong className="font-medium text-foreground">Desconexión inmediata:</strong> se revoca el
                          acceso real en GTM.
                        </li>
                        <li>
                          <strong className="font-medium text-foreground">Eliminación definitiva:</strong> todo lo
                          relacionado se borrará permanentemente en 90 días.
                        </li>
                        <li>
                          <strong className="font-medium text-foreground">Restauración manual:</strong> puedes cancelar
                          este proceso antes del plazo, pero deberás reconectar las propiedades a mano desde Ajustes, en
                          la sección Conexión.
                        </li>
                      </ul>
                    </>
                  )}
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel>Cancelar</AlertDialogCancel>
                  <AlertDialogAction onClick={handleDelete}>
                    {status && status.propertyCount === 0 ? 'Eliminar' : 'Programar eliminación'}
                  </AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          ) : null}
        </div>
      </DialogContent>
    </Dialog>
  );
}
