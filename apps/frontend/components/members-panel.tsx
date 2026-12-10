'use client';

import { Suspense, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { AlertTriangle, Crown, Folder, Mail, UserPlus } from 'lucide-react';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from './ui/alert-dialog';
import { authClient } from '../lib/auth-client';
import { useActiveOrganization } from '../hooks/use-active-organization';
import { useActiveProperties } from '../hooks/use-active-properties';
import { usePropertyAccessGrants, useGrantPropertyAccess, useRevokePropertyAccess } from '../hooks/use-property-access';
import { useMyPropertyRole } from '../hooks/use-my-property-role';
import { useDemoMode } from '../hooks/use-demo-mode';
import type { OrganizationRole } from '../hooks/use-my-organization-roles';
import { ORGANIZATION_ROLE_LABEL, PROPERTY_ROLE_LABEL } from '../lib/organization-role';
import type { PropertyRole } from '../lib/types';
import { cn } from '../lib/utils';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './ui/select';
import { Skeleton } from './ui/skeleton';
import { ErrorState } from './error-state';
import { ActivePropertySwitcher } from './active-property-switcher';

const NO_ACCESS = 'none';

/** Fila de la lista de miembros — avatar con inicial + email + control de rol a la derecha (ver ajustes-modelo-ui.html de referencia: lista con borde propio, no una tabla). */
function MemberRow({ email, children }: { email: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center gap-3 px-4 py-3">
      <span
        aria-hidden="true"
        className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-primary/25 to-primary/10 text-sm font-medium text-primary"
      >
        {email.charAt(0).toUpperCase()}
      </span>
      <span className="min-w-0 flex-1 truncate text-sm">{email}</span>
      {children}
    </div>
  );
}

/** Pill de rol de solo lectura — mismo estilo "role-tag" de la referencia (redondeado, mayúsculas, chico). La corona va DENTRO del pill para el owner. */
function RolePill({ label, isOwner }: { label: string; isOwner: boolean }) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 rounded-full px-3 py-1 text-xs font-semibold uppercase tracking-wide',
        isOwner ? 'bg-warning/15 text-warning-subtle-foreground' : 'bg-muted text-muted-foreground'
      )}
    >
      {label}
      {isOwner && <Crown className="h-3.5 w-3.5 shrink-0" aria-label="Propietario de la organización" />}
    </span>
  );
}

/**
 * "Miembros y roles" — no estaba en las 7 pantallas de REQUIREMENTS.md
 * original, es la pieza de administración que el control de acceso
 * granular necesita para ser usable (ver el plan de multitenancy, M2).
 * Invitar/listar miembros de la organización ya lo cubre Better Auth
 * (organizationClient); el rol POR PROPIEDAD es lo que agrega este panel.
 */
export function MembersPanel() {
  return (
    <Suspense fallback={null}>
      <MembersPanelInner />
    </Suspense>
  );
}

function MembersPanelInner() {
  const { activeOrganization, isLoading: isLoadingOrg } = useActiveOrganization();
  const {
    activeAliases,
    isLoading: isLoadingProperty,
    isError: isErrorProperty,
    error: propertyError,
    refetch: refetchProperty,
  } = useActiveProperties();
  const [viewedAlias, setViewedAlias] = useState<string | null>(null);
  const activeAlias = (viewedAlias && activeAliases.includes(viewedAlias) ? viewedAlias : activeAliases[0]) ?? null;
  const { data: grants, isLoading: isLoadingGrants } = usePropertyAccessGrants(activeAlias);
  const queryClient = useQueryClient();
  const grantAccess = useGrantPropertyAccess(activeAlias);
  const revokeAccess = useRevokePropertyAccess(activeAlias);
  const { hasAtLeast: myPropertyRoleAtLeast } = useMyPropertyRole(activeAlias);
  const canManagePropertyRoles = myPropertyRoleAtLeast('admin');
  const { data: activeMemberRole } = authClient.useActiveMemberRole();
  const { isDemoMode } = useDemoMode();
  // Invitar/cambiar rol de organización van por Better Auth directo (no por
  // lib/api-client.ts) — el interceptor del modo demo no los alcanza, así
  // que se deshabilitan en vez de arriesgar tocar el backend real mientras
  // el modo demo está activo (ver lib/demo-data.ts).
  const canInvite = !isDemoMode && (activeMemberRole?.role === 'owner' || activeMemberRole?.role === 'admin');

  const [inviteEmail, setInviteEmail] = useState('');
  // Nunca 'owner' acá — la organización tiene un solo owner (quien la creó),
  // transferir esa titularidad es una acción aparte, no algo que se elige al
  // invitar. Better Auth sí lo permitiría (rechaza según el rol de quien
  // invita, no por la app), pero no lo ofrecemos en este selector.
  const [inviteRole, setInviteRole] = useState<'member' | 'admin'>('member');
  const [isInviting, setIsInviting] = useState(false);
  const [updatingMemberId, setUpdatingMemberId] = useState<string | null>(null);
  // Quitar acceso es destructivo (la persona pierde visibilidad/edición de la
  // propiedad de inmediato) — a diferencia de asignar un rol, pide
  // confirmación antes de ejecutarse (mismo patrón que "Desconectar
  // propiedad"/"Desvincular cuenta de Google" en connection-panel.tsx).
  const [pendingRevoke, setPendingRevoke] = useState<{ userId: string; email: string } | null>(null);

  if (isLoadingOrg || isLoadingProperty) {
    return (
      <div className="flex flex-col gap-3">
        <Skeleton className="h-9 w-64" />
        <Skeleton className="h-24 w-full" />
      </div>
    );
  }
  if (isErrorProperty) {
    return (
      <ErrorState
        message={propertyError instanceof Error ? propertyError.message : 'No se pudieron cargar las propiedades.'}
        onRetry={() => refetchProperty()}
      />
    );
  }
  if (!activeOrganization) {
    return (
      <p className="text-sm text-muted-foreground">Elige una organización arriba para administrar a sus integrantes.</p>
    );
  }

  const grantByUserId = new Map((grants ?? []).map((grant) => [grant.userId, grant.role]));
  // El owner siempre arriba de todo y siempre visible — antes esta lista
  // entera quedaba escondida detrás de "elige una propiedad" (pedido
  // explícito: "debe salir el administrador, siempre").
  const ORGANIZATION_ROLE_RANK: Record<string, number> = { owner: 0, admin: 1, member: 2 };
  const sortedMembers = [...activeOrganization.members].sort(
    (a, b) => (ORGANIZATION_ROLE_RANK[a.role] ?? 99) - (ORGANIZATION_ROLE_RANK[b.role] ?? 99)
  );

  async function handleInvite(event: React.FormEvent) {
    event.preventDefault();
    if (!inviteEmail.trim() || isInviting) return;
    setIsInviting(true);
    const { error } = await authClient.organization.inviteMember({
      email: inviteEmail.trim(),
      role: inviteRole,
      organizationId: activeOrganization!.id,
    });
    setIsInviting(false);
    if (error) {
      toast.error(error.message ?? 'No se pudo enviar la invitación.');
      return;
    }
    toast.success(`Invitación enviada a ${inviteEmail.trim()} como ${ORGANIZATION_ROLE_LABEL[inviteRole]}.`);
    setInviteEmail('');
    setInviteRole('member');
  }

  /**
   * Cambiar el rol de organización de un miembro YA existente — distinto del
   * rol elegido al invitar (arriba). Incluye 'owner': Better Auth no tiene un
   * endpoint separado de "transferir titularidad", es este mismo
   * `updateMemberRole` (permite más de un owner a la vez) — asignarle 'owner'
   * a otra persona ES transferir/compartir la titularidad. El backend
   * rechaza degradarse a uno mismo si es el único owner que queda
   * (`YOU_CANNOT_LEAVE_THE_ORGANIZATION_WITHOUT_AN_OWNER`) y rechaza que
   * alguien sin rol owner toque un rol owner — no se duplica esa validación
   * acá, solo se muestra el error real si el backend la rechaza.
   */
  async function handleOrganizationRoleChange(
    member: { id: string; user: { email: string } },
    newRole: OrganizationRole
  ) {
    setUpdatingMemberId(member.id);
    const { error } = await authClient.organization.updateMemberRole({
      memberId: member.id,
      role: newRole,
      organizationId: activeOrganization!.id,
    });
    setUpdatingMemberId(null);
    if (error) {
      toast.error(error.message ?? 'No se pudo cambiar el rol.');
      return;
    }
    // El rol propio también se muestra en el selector de organizaciones.
    void queryClient.invalidateQueries({ queryKey: ['my-organization-roles'] });
    toast.success(`${member.user.email} ahora es ${ORGANIZATION_ROLE_LABEL[newRole]} de la organización.`);
  }

  function handlePropertyRoleChange(userId: string, email: string, value: string) {
    if (!activeAlias) return;
    if (value === NO_ACCESS) {
      setPendingRevoke({ userId, email });
      return;
    }
    grantAccess.mutate(
      { userId, role: value as PropertyRole },
      {
        onSuccess: () =>
          toast.success(`${email} ahora es ${PROPERTY_ROLE_LABEL[value as PropertyRole]} en ${activeAlias}.`),
        onError: (error) => toast.error(error instanceof Error ? error.message : 'No se pudo asignar el rol.'),
      }
    );
  }

  function handleConfirmRevoke() {
    if (!pendingRevoke) return;
    const { userId, email } = pendingRevoke;
    revokeAccess.mutate(userId, {
      onSuccess: () => toast.success(`Se le quitó el acceso a ${email} sobre ${activeAlias}.`),
      onError: (error) => toast.error(error instanceof Error ? error.message : 'No se pudo quitar el acceso.'),
    });
    setPendingRevoke(null);
  }

  return (
    <div className="flex flex-col gap-8">
      <div className="flex flex-col gap-2.5">
        <h2 className="text-sm font-medium text-foreground">Invitar a la organización</h2>
        <form onSubmit={handleInvite} className="flex flex-col gap-3 sm:flex-row sm:items-end">
          <div className="flex flex-1 flex-col gap-1.5">
            <div className="relative">
              <Mail
                className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
                aria-hidden="true"
              />
              <Input
                id="invite-email"
                type="email"
                aria-label="Correo electrónico"
                placeholder="alguien@ejemplo.com"
                value={inviteEmail}
                onChange={(event) => setInviteEmail(event.target.value)}
                className="pl-9"
              />
            </div>
          </div>
          <div className="flex flex-col gap-1.5 sm:w-40">
            <Select value={inviteRole} onValueChange={(value) => setInviteRole(value as 'member' | 'admin')}>
              <SelectTrigger id="invite-role" aria-label="Rol">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="member">{ORGANIZATION_ROLE_LABEL.member}</SelectItem>
                <SelectItem value="admin">{ORGANIZATION_ROLE_LABEL.admin}</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <Button
            type="submit"
            className="gap-2"
            disabled={isInviting || inviteEmail.trim().length === 0 || !canInvite}
            title={
              isDemoMode
                ? 'No disponible en el modo demo'
                : canInvite
                  ? undefined
                  : 'Necesitas ser administrador o propietario de la organización para invitar.'
            }
          >
            <UserPlus className="h-4 w-4" aria-hidden="true" />
            Invitar
          </Button>
        </form>
      </div>

      {/*
        Miembros de la organización — siempre visible, sin depender de tener
        una propiedad activa (antes vivía adentro del mismo bloque de abajo,
        gateado por activeAlias). El owner queda primero y con corona.
        Editable por owner/admin — asignar 'Owner' acá es la forma real de
        transferir/compartir la titularidad (ver handleOrganizationRoleChange).
        Lista con borde propio (ver ajustes-modelo-ui.html), no una tabla.
      */}
      <div className="flex flex-col gap-2.5">
        <h2 className="text-sm font-medium text-foreground">Integrantes de la organización</h2>
        <div className="divide-y divide-border overflow-hidden rounded-lg border border-border">
          {sortedMembers.map((member) => {
            const role = member.role as OrganizationRole;
            const iAmOwner = activeMemberRole?.role === 'owner';
            const ownerCount = sortedMembers.filter((m) => m.role === 'owner').length;
            // Si es el ÚNICO owner, ni el select se ofrece — cambiarse a sí
            // mismo a Admin/Miembro dejaría la organización sin ningún owner.
            // Better Auth ya lo rechaza (YOU_CANNOT_LEAVE_THE_ORGANIZATION_WITHOUT_AN_OWNER),
            // pero mostrar un control que siempre va a fallar es peor que no
            // mostrarlo — hay que transferirle el rol a otra persona primero
            // (dejando 2+ owners) para recién ahí poder bajarse.
            const isSoleOwner = role === 'owner' && ownerCount <= 1;
            // Solo un owner puede tocar el rol de otro owner (o convertir a
            // alguien en owner) — Better Auth lo rechaza igual, esto solo
            // evita mostrar un control que va a fallar seguro.
            const canEditThisRow = canInvite && (role !== 'owner' || iAmOwner) && !isSoleOwner;
            return (
              <MemberRow key={member.id} email={member.user.email}>
                <span
                  title={
                    isSoleOwner
                      ? 'No puedes cambiar el rol del único propietario. Primero haz propietario a otra persona.'
                      : undefined
                  }
                >
                  {canEditThisRow ? (
                    <Select
                      value={role}
                      onValueChange={(value) => handleOrganizationRoleChange(member, value as OrganizationRole)}
                      disabled={updatingMemberId === member.id}
                    >
                      <SelectTrigger
                        aria-label={`Rol de organización de ${member.user.email}`}
                        className="h-7 gap-1.5 rounded-full border-transparent bg-muted px-3 text-xs font-semibold uppercase tracking-wide text-muted-foreground"
                      >
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="member">{ORGANIZATION_ROLE_LABEL.member}</SelectItem>
                        <SelectItem value="admin">{ORGANIZATION_ROLE_LABEL.admin}</SelectItem>
                        {iAmOwner && <SelectItem value="owner">{ORGANIZATION_ROLE_LABEL.owner}</SelectItem>}
                      </SelectContent>
                    </Select>
                  ) : (
                    <RolePill label={ORGANIZATION_ROLE_LABEL[role] ?? member.role} isOwner={role === 'owner'} />
                  )}
                </span>
              </MemberRow>
            );
          })}
        </div>
      </div>

      <div className="flex flex-col gap-2.5">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-medium text-foreground">Rol en {activeAlias ?? 'ninguna propiedad'}</h2>
          <ActivePropertySwitcher
            activeAliases={activeAliases}
            selected={activeAlias ?? ''}
            onChange={setViewedAlias}
          />
        </div>
        {!activeAlias && (
          <div className="flex items-center gap-4 rounded-lg border border-border p-5 text-muted-foreground">
            <Folder className="h-6 w-6 shrink-0" aria-hidden="true" />
            <p className="text-sm leading-snug">Elige una propiedad arriba para asignar roles.</p>
          </div>
        )}
        {activeAlias && isLoadingGrants && <p className="text-sm text-muted-foreground">Cargando…</p>}
        {activeAlias && !isLoadingGrants && (
          <div className="divide-y divide-border overflow-hidden rounded-lg border border-border">
            {sortedMembers.map((member) => (
              <MemberRow key={member.id} email={member.user.email}>
                <span data-testid={`property-role-${member.user.email}`}>
                  <Select
                    value={grantByUserId.get(member.userId) ?? NO_ACCESS}
                    onValueChange={(value) => handlePropertyRoleChange(member.userId, member.user.email, value)}
                    disabled={!canManagePropertyRoles || grantAccess.isPending || revokeAccess.isPending}
                  >
                    <SelectTrigger
                      aria-label={`Rol de ${member.user.email} en ${activeAlias}`}
                      className="h-7 gap-1.5 rounded-full border-transparent bg-muted px-3 text-xs font-semibold uppercase tracking-wide text-muted-foreground"
                      title={
                        !canManagePropertyRoles
                          ? 'Necesitas ser administrador de esta propiedad para cambiar accesos.'
                          : grantAccess.isPending || revokeAccess.isPending
                            ? 'Aplicando un cambio de acceso…'
                            : undefined
                      }
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value={NO_ACCESS}>Sin acceso</SelectItem>
                      {(Object.keys(PROPERTY_ROLE_LABEL) as PropertyRole[]).map((role) => (
                        <SelectItem key={role} value={role}>
                          {PROPERTY_ROLE_LABEL[role]}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </span>
              </MemberRow>
            ))}
          </div>
        )}
      </div>

      <AlertDialog open={pendingRevoke !== null} onOpenChange={(open) => !open && setPendingRevoke(null)}>
        <AlertDialogContent>
          <AlertDialogHeader icon={AlertTriangle}>
            <AlertDialogTitle>¿Quitar el acceso de {pendingRevoke?.email}?</AlertDialogTitle>
            <AlertDialogDescription>
              Deja de ver y editar {activeAlias} de inmediato. Puedes volver a asignarle un rol cuando quieras.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancelar</AlertDialogCancel>
            <AlertDialogAction onClick={handleConfirmRevoke}>Quitar acceso</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
