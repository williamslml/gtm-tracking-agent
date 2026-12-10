'use client';

/**
 * Sección «Rol / Alcance / Recibe eventos de» del detalle de una propiedad:
 * resumen de solo lectura y, al editar, el mismo formulario del alta.
 */
import { useState } from 'react';
import { describeRoles, describeScope, useContainerRole } from '../hooks/use-container-role';
import { Button } from './ui/button';
import { ContainerRoleForm, ROLE_NOT_CONFIRMED_BANNER } from './container-role-form';

export function ContainerRoleSection({ alias }: { alias: string }) {
  const { data } = useContainerRole(alias);
  const [editing, setEditing] = useState(false);

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Roles de la propiedad</span>
        {!editing && (
          <Button type="button" size="sm" variant="outline" onClick={() => setEditing(true)} disabled={!data}>
            {data?.confirmed ? 'Editar roles' : 'Elegir roles'}
          </Button>
        )}
      </div>
      {editing ? (
        <ContainerRoleForm alias={alias} onSaved={() => setEditing(false)} />
      ) : data?.confirmed ? (
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
          <dt className="text-muted-foreground">Rol</dt>
          <dd>{describeRoles(data.roles)}</dd>
          {data.roles.length > 0 && (
            <>
              <dt className="text-muted-foreground">Alcance</dt>
              <dd>{describeScope(data.scope)}</dd>
            </>
          )}
          {data.roles.includes('tracking') && (
            <>
              <dt className="text-muted-foreground">Recibe eventos de</dt>
              <dd>
                {data.receivesFrom.length > 0
                  ? data.receivesFrom.map((source) => (source === alias ? 'esta misma propiedad' : source)).join(', ')
                  : 'Ningún constructor todavía'}
              </dd>
            </>
          )}
        </dl>
      ) : (
        data && (
          <div role="status" className="rounded-lg border border-warning/40 bg-warning-subtle px-3 py-2 text-xs text-warning-subtle-foreground">
            {ROLE_NOT_CONFIRMED_BANNER}
          </div>
        )
      )}
    </div>
  );
}
