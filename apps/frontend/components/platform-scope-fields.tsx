'use client';

/**
 * Alcance de una conexión de plataforma: todo el alcance del contenedor que la
 * envía (por defecto), un dominio, un subdominio o algunas rutas. Un sitio
 * puede tener varios GA4, píxeles o proyectos de Clarity, cada uno para una
 * parte. Mismo modelo que el rol del contenedor (container-role-form.tsx).
 */
import type { ContainerScope, ScopeType } from '../hooks/use-container-role';
import { Input } from './ui/input';
import { Label } from './ui/label';
import { Textarea } from './ui/textarea';

export interface PlatformScopeDraft {
  type: ScopeType | 'container';
  host: string;
  routesText: string;
}

export const EMPTY_SCOPE_DRAFT: PlatformScopeDraft = { type: 'container', host: '', routesText: '' };

export function draftFromScope(scope: ContainerScope | null | undefined): PlatformScopeDraft {
  if (!scope) return EMPTY_SCOPE_DRAFT;
  return { type: scope.type, host: scope.host ?? '', routesText: scope.routes.join('\n') };
}

/** Lo que se manda al backend: `null` = todo el alcance del contenedor. */
export function scopeFromDraft(draft: PlatformScopeDraft): { type: ScopeType; host: string | null; routes: string[] } | null {
  if (draft.type === 'container') return null;
  const routes = draft.routesText
    .split(/[\n,]/)
    .map((route) => route.trim())
    .filter(Boolean);
  return { type: draft.type, host: draft.host.trim() || null, routes: draft.type === 'routes' ? routes : [] };
}

export function describePlatformScope(scope: ContainerScope | null | undefined): string {
  if (!scope) return 'Todo el alcance de la propiedad';
  if (scope.type === 'routes') return `${scope.routes.join(', ')}${scope.host ? ` en ${scope.host}` : ''}`;
  if (scope.type === 'subdomain') return `Subdominio: ${scope.host ?? ''}`.trim();
  return scope.host ? `Dominio: ${scope.host}` : 'Dominio';
}

const OPTIONS: Array<{ value: PlatformScopeDraft['type']; label: string }> = [
  { value: 'container', label: 'Todo el alcance de la propiedad' },
  { value: 'domain', label: 'Dominio' },
  { value: 'subdomain', label: 'Subdominio' },
  { value: 'routes', label: 'Rutas' },
];

export function PlatformScopeFields({
  idPrefix,
  value,
  onChange,
}: {
  idPrefix: string;
  value: PlatformScopeDraft;
  onChange: (next: PlatformScopeDraft) => void;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={`${idPrefix}-scope`}>Dónde aplica</Label>
      <select
        id={`${idPrefix}-scope`}
        value={value.type}
        onChange={(event) => onChange({ ...value, type: event.target.value as PlatformScopeDraft['type'] })}
        className="h-9 rounded-md border border-border bg-background px-3 text-sm"
      >
        {OPTIONS.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
      {value.type !== 'container' && (
        <>
          <Label htmlFor={`${idPrefix}-scope-host`}>{value.type === 'subdomain' ? 'Subdominio' : 'Dominio'}</Label>
          <Input
            id={`${idPrefix}-scope-host`}
            value={value.host}
            onChange={(event) => onChange({ ...value, host: event.target.value })}
            placeholder={value.type === 'subdomain' ? 'shop.tusitio.com o *.tusitio.com' : 'tusitio.com'}
            className="h-9 text-sm"
          />
        </>
      )}
      {value.type === 'routes' && (
        <>
          <Label htmlFor={`${idPrefix}-scope-routes`}>Rutas (una por línea)</Label>
          <Textarea
            id={`${idPrefix}-scope-routes`}
            value={value.routesText}
            rows={3}
            placeholder={'/checkout\n/cuenta/*'}
            onChange={(event) => onChange({ ...value, routesText: event.target.value })}
          />
        </>
      )}
      <span className="text-xs text-muted-foreground">
        Puedes enviar el mismo evento a varios destinos. Solo se avisa si el mismo ID lo recibe dos veces en una ruta.
      </span>
    </div>
  );
}
