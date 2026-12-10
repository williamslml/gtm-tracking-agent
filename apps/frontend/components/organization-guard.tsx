'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { useActiveOrganization } from '../hooks/use-active-organization';
import { useMyOrganizationRoles } from '../hooks/use-my-organization-roles';
import { ORGANIZATION_ROLE_BADGE_VARIANT, ORGANIZATION_ROLE_LABEL } from '../lib/organization-role';
import { Skeleton } from './ui/skeleton';
import { AuthLayout } from './auth-layout';
import { Badge } from './ui/badge';
import { Button } from './ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from './ui/card';

/**
 * Un usuario puede pertenecer a varias organizaciones (`member` es
 * muchos-a-muchos, ver ARCHITECTURE.md 13). Al iniciar sesión (no al
 * registrarse) la sesión nueva arranca SIN ninguna organización activa
 * marcada — Better Auth no la persiste entre logins. Esto NO es lo mismo
 * que "no pertenece a ninguna organización todavía": confundir los dos casos
 * era justo el bug real de esta sesión de trabajo (ver ARCHITECTURE.md
 * 13.4) — mandaba a cualquiera sin organización activa a `/complete-profile`
 * como si fuera un usuario nuevo, incluso a alguien con 3 organizaciones que
 * simplemente todavía no había elegido con cuál trabajar hoy.
 *
 * - 1 sola organización → se activa sola, sin pedir nada.
 * - 2+ organizaciones sin ninguna activa → selector acá mismo (nunca manda a
 *   crear/unirse a otra).
 * - 0 organizaciones → recién ahí, `/complete-profile` (usuario nuevo de
 *   verdad).
 */
export function OrganizationGuard({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const { organizations, activeOrganization, setActiveOrganizationId, isLoading } = useActiveOrganization();
  const { rolesByOrgId } = useMyOrganizationRoles();

  const shouldAutoSelect = !isLoading && !activeOrganization && organizations.length === 1;
  const needsToChoose = !isLoading && !activeOrganization && organizations.length > 1;
  const isNewUser = !isLoading && !activeOrganization && organizations.length === 0;

  useEffect(() => {
    if (shouldAutoSelect) {
      void setActiveOrganizationId(organizations[0]!.id);
    }
  }, [shouldAutoSelect, organizations, setActiveOrganizationId]);

  useEffect(() => {
    if (isNewUser) {
      router.replace('/complete-profile');
    }
  }, [isNewUser, router]);

  if (isLoading || shouldAutoSelect || isNewUser || !activeOrganization) {
    if (needsToChoose) {
      return (
        <AuthLayout>
          <Card className="w-full shadow-md">
            <CardHeader className="gap-1">
              <CardTitle role="heading" aria-level={1} className="text-base">¿Con qué organización quieres trabajar?</CardTitle>
              <CardDescription>
                Perteneces a varias. Elige una para empezar. Después puedes cambiar desde el selector de la barra
                lateral.
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-2">
              {organizations.map((org) => {
                const role = rolesByOrgId.get(org.id);
                return (
                  <Button
                    key={org.id}
                    variant="outline"
                    className="justify-between"
                    onClick={() => setActiveOrganizationId(org.id)}
                  >
                    <span className="truncate">{org.name}</span>
                    {role && (
                      <Badge variant={ORGANIZATION_ROLE_BADGE_VARIANT[role]}>{ORGANIZATION_ROLE_LABEL[role]}</Badge>
                    )}
                  </Button>
                );
              })}
            </CardContent>
          </Card>
        </AuthLayout>
      );
    }

    return (
      <div className="flex h-screen">
        <div className="hidden w-64 shrink-0 flex-col gap-2 border-r border-border p-4 md:flex">
          <Skeleton className="h-8 w-full" />
          <Skeleton className="h-8 w-full" />
          <Skeleton className="h-8 w-full" />
        </div>
        <div className="flex flex-1 flex-col">
          <div className="border-b border-border p-4">
            <Skeleton className="h-6 w-32" />
          </div>
        </div>
      </div>
    );
  }
  return <>{children}</>;
}
