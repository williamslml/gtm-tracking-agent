'use client';

import { useEffect, useState } from 'react';
import { ChevronsUpDown, Info } from 'lucide-react';
import { toast } from 'sonner';
import { useActiveOrganization } from '../hooks/use-active-organization';
import { useActiveProperties } from '../hooks/use-active-properties';
import { useCreateOrganizationAndActivate } from '../hooks/use-complete-org-setup';
import { useMyOrganizationRoles } from '../hooks/use-my-organization-roles';
import { useOrganizationPropertyCounts } from '../hooks/use-organization-property-counts';
import { useDemoMode } from '../hooks/use-demo-mode';
import { ORGANIZATION_ROLE_BADGE_VARIANT, ORGANIZATION_ROLE_LABEL } from '../lib/organization-role';
import { OrganizationDetailsDialog } from './organization-details-dialog';
import { Badge } from './ui/badge';
import { Button } from './ui/button';
import { Checkbox } from './ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from './ui/dialog';
import { Input } from './ui/input';
import { Label } from './ui/label';
import { RevealText } from './ui/reveal-text';
import { Skeleton } from './ui/skeleton';
import { cn } from '../lib/utils';

const MAX_ACTIVE_PROPERTIES = 2;

/**
 * Selector unificado del sidebar (pedido explícito, ver Sidebar-plantilla.htm)
 * — reemplaza a OrganizationSwitcher + PropertySwitcher apilados. Un botón
 * abre un diálogo de 2 columnas: organizaciones (izquierda, cambia la
 * organización activa de sesión al clickear — mismo efecto inmediato que ya
 * tenía el <Select> que reemplaza) y propiedades de esa organización
 * (derecha, selección múltiple real contra use-active-properties.ts).
 *
 * La selección de propiedades es un borrador local hasta "Aplicar" — cambiar
 * de organización, en cambio, es inmediato (no hay forma de "cancelar" un
 * cambio de sesión, mismo comportamiento que el selector viejo).
 */
export function WorkspacePicker() {
  const {
    organizations,
    activeOrganization,
    setActiveOrganizationId,
    isLoading: isLoadingOrg,
  } = useActiveOrganization();
  const { rolesByOrgId } = useMyOrganizationRoles();
  const { countsByOrgId } = useOrganizationPropertyCounts();
  const { isDemoMode } = useDemoMode();
  const { createAndActivate, isPending: isCreating } = useCreateOrganizationAndActivate();
  const { properties, activeAliases, setActiveProperties, isLoading: isLoadingProperties } = useActiveProperties();

  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<string[]>(activeAliases);
  const [creatingOrg, setCreatingOrg] = useState(false);
  const [newOrgName, setNewOrgName] = useState('');
  const [detailsOrgId, setDetailsOrgId] = useState<string | null>(null);
  // Un cambio por vez: dos clics seguidos lanzaban dos cambios sin orden garantizado.
  const [switchingOrgId, setSwitchingOrgId] = useState<string | null>(null);

  async function switchOrganization(organizationId: string) {
    if (switchingOrgId) return;
    setSwitchingOrgId(organizationId);
    try {
      await setActiveOrganizationId(organizationId);
    } catch {
      toast.error('No se pudo cambiar de organización. Inténtalo nuevamente.');
    } finally {
      setSwitchingOrgId(null);
    }
  }

  // El borrador arranca de nuevo con lo que ya está aplicado cada vez que se abre.
  useEffect(() => {
    if (open) setDraft(activeAliases);
  }, [open, activeAliases]);

  if (isLoadingOrg) return <Skeleton className="h-14 w-full" />;

  const activeRole = activeOrganization ? rolesByOrgId.get(activeOrganization.id) : undefined;
  // En sandbox los endpoints de conteo por organización devuelven {} (neutrales,
  // ver demo-data.ts), así que el badge usa las propiedades reales disponibles;
  // la intro de Demo Mode describe el estado del sandbox, no la conexión real.
  const activeOrgPropertyCount = activeOrganization
    ? isDemoMode
      ? properties.length
      : (countsByOrgId.get(activeOrganization.id) ?? 0)
    : 0;

  function toggleDraft(alias: string) {
    setDraft((prev) => {
      if (prev.includes(alias)) return prev.filter((a) => a !== alias);
      if (prev.length >= MAX_ACTIVE_PROPERTIES) return prev;
      return [...prev, alias];
    });
  }

  function handleApply() {
    setActiveProperties(draft);
    setOpen(false);
  }

  const detailsOrg = detailsOrgId ? organizations.find((org) => org.id === detailsOrgId) : undefined;

  async function handleCreateOrg(event: React.FormEvent) {
    event.preventDefault();
    if (!newOrgName.trim() || isCreating) return;
    const result = await createAndActivate(newOrgName.trim());
    if ('error' in result) {
      toast.error(result.error);
      return;
    }
    toast.success(`"${newOrgName.trim()}" creada.`);
    setNewOrgName('');
    setCreatingOrg(false);
  }

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="flex w-full items-center justify-between gap-2 rounded-lg border border-border bg-card px-3 py-2 text-left transition-colors hover:border-muted-foreground/40 hover:bg-muted/40"
      >
        <RevealText className="text-xs font-semibold uppercase tracking-wide text-foreground">
          {activeOrganization?.name ?? 'Sin organización'}
        </RevealText>
        {activeOrganization && (
          <Badge variant="default" className="shrink-0 gap-1 px-1.5 py-0 text-[0.55rem] normal-case">
            <span
              className={cn('h-1.5 w-1.5 rounded-full', activeOrgPropertyCount > 0 ? 'bg-success' : 'bg-destructive')}
              aria-hidden="true"
            />
            {activeOrgPropertyCount > 0
              ? `${activeOrgPropertyCount} ${activeOrgPropertyCount === 1 ? 'activo' : 'activos'}`
              : 'Inactivo'}
          </Badge>
        )}
        {activeRole && (
          <Badge
            variant={ORGANIZATION_ROLE_BADGE_VARIANT[activeRole]}
            className="shrink-0 px-1.5 py-0 text-[0.55rem] uppercase tracking-wide"
          >
            {ORGANIZATION_ROLE_LABEL[activeRole]}
          </Badge>
        )}
        <ChevronsUpDown className="h-4 w-4 shrink-0 text-muted-foreground" />
      </button>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-2xl p-0">
          <DialogHeader className="mb-0 border-b border-border px-4 py-3.5">
            <DialogTitle>Organización y propiedades</DialogTitle>
            <DialogDescription className="sr-only">
              Elige la organización activa y las propiedades sobre las que vas a trabajar.
            </DialogDescription>
          </DialogHeader>

          <div className="flex h-[420px]">
            {/* Columna 1: organizaciones */}
            <div className="w-1/2 overflow-y-auto border-r border-border bg-muted/30 p-3">
              <div className="mb-2 flex items-center justify-between px-2 py-1.5">
                <span className="text-[0.65rem] font-bold uppercase tracking-wide text-muted-foreground">
                  Organización
                </span>
                <button
                  type="button"
                  onClick={() => setCreatingOrg((v) => !v)}
                  className="text-xs font-semibold text-foreground transition-colors hover:underline"
                >
                  + Crear nueva
                </button>
              </div>

              {creatingOrg && (
                <form
                  onSubmit={handleCreateOrg}
                  className="mb-2 flex flex-col gap-2 rounded-lg border border-border bg-card p-2.5"
                >
                  <Label htmlFor="workspace-picker-new-org" className="text-xs">
                    Nombre de la organización
                  </Label>
                  <Input
                    id="workspace-picker-new-org"
                    autoFocus
                    className="h-8 text-xs"
                    placeholder="Mi otra empresa"
                    value={newOrgName}
                    onChange={(event) => setNewOrgName(event.target.value)}
                  />
                  <div className="flex gap-2">
                    <Button type="submit" size="sm" disabled={!newOrgName.trim() || isCreating}>
                      {isCreating ? 'Creando…' : 'Crear'}
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      disabled={isCreating}
                      onClick={() => {
                        setCreatingOrg(false);
                        setNewOrgName('');
                      }}
                    >
                      Cancelar
                    </Button>
                  </div>
                </form>
              )}

              <div className="flex flex-col gap-1.5">
                {organizations.map((org) => {
                  const role = rolesByOrgId.get(org.id);
                  const selected = org.id === activeOrganization?.id;
                  return (
                    // El clic en cualquier parte de la fila cambia de organización; el
                    // botón del nombre lo hace accesible por teclado (su clic sube a la fila).
                    <div
                      key={org.id}
                      onClick={() => !selected && void switchOrganization(org.id)}
                      className={cn(
                        'flex items-center gap-2 rounded-lg border px-3 py-2.5 text-xs transition-colors',
                        selected ? 'border-border bg-card' : 'border-transparent hover:bg-muted'
                      )}
                    >
                      {/* Botón propio (no la fila entera): el de detalles queda al lado y no anidado. */}
                      <button
                        type="button"
                        aria-pressed={selected}
                        disabled={switchingOrgId !== null}
                        className={cn(
                          'min-w-0 flex-1 truncate text-left disabled:cursor-wait',
                          selected ? 'font-semibold text-foreground' : 'font-medium text-muted-foreground'
                        )}
                      >
                        {org.name}
                      </button>
                      <button
                        type="button"
                        aria-label={`Detalles de "${org.name}"`}
                        onClick={(event) => {
                          event.stopPropagation();
                          setDetailsOrgId(org.id);
                        }}
                        className="shrink-0 text-muted-foreground transition-colors hover:text-foreground"
                      >
                        <Info className="h-3.5 w-3.5" />
                      </button>
                      {role && (
                        <Badge
                          variant={ORGANIZATION_ROLE_BADGE_VARIANT[role]}
                          className="shrink-0 px-1.5 py-0 text-[0.55rem] uppercase tracking-wide"
                        >
                          {ORGANIZATION_ROLE_LABEL[role]}
                        </Badge>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Columna 2: propiedades de la organización activa */}
            <div className="flex w-1/2 flex-col overflow-y-auto p-3">
              <div className="mb-2 flex items-center justify-between px-2 py-1.5">
                <span className="text-[0.65rem] font-bold uppercase tracking-wide text-muted-foreground">
                  Propiedades de {activeOrganization?.name ?? '—'}
                </span>
                {properties.length > 0 && properties.length <= MAX_ACTIVE_PROPERTIES && (
                  <button
                    type="button"
                    onClick={() => setDraft(draft.length === properties.length ? [] : properties.map((p) => p.alias))}
                    className="text-xs font-semibold text-foreground transition-colors hover:underline"
                  >
                    {draft.length === properties.length ? 'Ninguna' : 'Seleccionar todas'}
                  </button>
                )}
              </div>

              {draft.length >= MAX_ACTIVE_PROPERTIES && (
                <p className="mb-2 px-2 text-[0.7rem] text-muted-foreground">
                  Máximo {MAX_ACTIVE_PROPERTIES} propiedades activas a la vez.
                </p>
              )}

              {isLoadingProperties ? (
                <Skeleton className="h-9 w-full" />
              ) : properties.length === 0 ? (
                <p className="px-2 text-xs text-muted-foreground">
                  Esta organización todavía no tiene propiedades conectadas.
                </p>
              ) : (
                <div className="flex flex-col gap-1.5">
                  {properties.map((property) => {
                    const checked = draft.includes(property.alias);
                    const disabled = !checked && draft.length >= MAX_ACTIVE_PROPERTIES;
                    return (
                      <label
                        key={property.alias}
                        className={cn(
                          'flex w-full items-center justify-between gap-2 rounded-lg border px-3 py-2.5 text-left text-xs transition-colors',
                          disabled ? 'cursor-not-allowed opacity-50' : 'cursor-pointer',
                          checked ? 'border-muted-foreground/30 bg-muted/60' : 'border-border hover:bg-muted/30'
                        )}
                      >
                        <span className="flex min-w-0 items-center gap-2.5">
                          <Checkbox
                            checked={checked}
                            disabled={disabled}
                            onCheckedChange={() => toggleDraft(property.alias)}
                          />
                          <span className="truncate font-semibold text-foreground">{property.alias}</span>
                        </span>
                        {property.containerPublicId && (
                          <Badge variant="primary" className="shrink-0 px-1.5 py-0 text-[0.55rem] uppercase tracking-wide">
                            {property.containerPublicId}
                          </Badge>
                        )}
                      </label>
                    );
                  })}
                </div>
              )}
            </div>
          </div>

          <div className="flex items-center justify-between border-t border-border bg-muted/30 px-4 py-3">
            <span className="text-xs font-medium text-muted-foreground">
              {draft.length === 0
                ? 'Sin propiedades seleccionadas'
                : draft.length === 1
                  ? `1 propiedad seleccionada`
                  : `${draft.length} propiedades seleccionadas`}
            </span>
            <Button type="button" size="sm" onClick={handleApply}>
              Guardar
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {detailsOrg && (
        <OrganizationDetailsDialog
          open={detailsOrgId !== null}
          onOpenChange={(next) => !next && setDetailsOrgId(null)}
          organizationId={detailsOrg.id}
          organizationName={detailsOrg.name}
          role={rolesByOrgId.get(detailsOrg.id)}
        />
      )}
    </>
  );
}
