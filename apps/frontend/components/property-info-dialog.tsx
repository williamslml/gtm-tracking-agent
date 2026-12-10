'use client';

/**
 * Detalle de una propiedad conectada.
 */
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Building2, Pencil, RefreshCw } from 'lucide-react';
import { useInstallTrackingSdk, useRenameProperty, useTrackingSdkStatus, useUpdatePropertyBaseUrl, useUpdatePropertyDescription, type InstallTrackingSdkResult } from '../hooks/use-property-lifecycle';
import { cn } from '../lib/utils';
import { APP_NAME } from '../lib/app-name';
import { Button } from './ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from './ui/dialog';
import { PartnersSummary } from './partners-summary';
import { PropertyValidationFrequency } from './validation-frequency-setting';
import { useMyPropertyRole } from '../hooks/use-my-property-role';
import { Input } from './ui/input';
import { HUB_SDK_INSTALLED, HUB_SDK_NOT_NEEDED, HUB_SDK_REMOVAL_HELP, SDK_NATIVE_ONLY, SDK_NOT_MANAGED } from '../lib/tracking-sdk-hub-copy';
import { ContainerRoleSection } from './container-role-section';
import { ROLE_NOT_CONFIRMED_BANNER } from './container-role-form';
import { Textarea } from './ui/textarea';
import { TaggingStylesField } from './tagging-styles-field';
import type { TaggingStyle } from '../lib/types';
import { linkActiveSpace } from '../lib/space-attestation';

/** Lo que hace falta para el popup de detalles — tanto `GtmProperty` (activa) como `DisconnectedProperty` (desconectada) cumplen esto de sobra, así que el mismo popup sirve para las dos sin ninguna conversión. */
interface PropertyDetails {
  alias: string;
  accountId: string;
  containerId: string;
  /** `publicId` real del contenedor (`GTM-XXXXXXX`) — `null` solo en propiedades conectadas antes de este campo. */
  containerPublicId?: string | null;
  /** Solo presente en propiedades desconectadas — si viene, el popup agrega el aviso de cuándo se borra definitivamente (pedido explícito: "al darle click para abrir el detalle, también debe salir cuando días sale para que se elimine"). */
  daysUntilDeletion?: number;
  /** Solo presente en propiedades activas (`GtmProperty`) — una desconectada no tiene sentido editarla acá. Puede ser `null` en una propiedad conectada antes de este campo. */
  baseUrl?: string | null;
  /** Contexto libre para "Knowledge" (ver ARCHITECTURE.md 12.6) — mismo criterio que `baseUrl`: solo tiene sentido editarlo en una propiedad activa. */
  description?: string | null;
  /** Formas de etiquetar (solo en propiedades activas): código de seguimiento, etiquetas directas de Tag Manager o las dos. */
  taggingStyles?: TaggingStyle[];
}

/**
 * Popup de detalle de una propiedad — EL MISMO para activas y desconectadas
 * (pedido explícito: "tanto propiedad conectadas como desconectadas tienen
 * el mismo popup de detalles"), calcado del mockup UI-ajustes.html
 * (#info-modal). Sin botón "Cerrar" — ya está la X del Dialog arriba a la
 * derecha, tener las dos era redundante (pedido explícito). El alias se
 * puede editar desde acá mismo (pedido explícito), con el mismo patrón de
 * lápiz-para-editar que el correo de contacto en notificaciones.
 */
export function PropertyInfoDialog({
  property,
  isOrgAdmin,
  onOpenChange,
  onUpdated,
  onOpenPartners,
  onOpenSdkOptions,
}: {
  property: PropertyDetails | null;
  isOrgAdmin: boolean;
  onOpenChange: (open: boolean) => void;
  /** Mergea los valores devueltos por el backend después de una mutación de dominio/descripción — sin esto, el popup (que renderiza el snapshot de `property` congelado al abrir) seguiría mostrando el valor viejo hasta cerrarlo, aunque la lista sí se refresque (query invalidation). */
  onUpdated?: (updates: Partial<PropertyDetails>) => void;
  /** Abre el popup de Partners (navegación "ir y volver": este popup se cierra, no queda uno sobre otro). */
  onOpenPartners?: () => void;
  /** Abre el popup con las dos formas de instalar el SDK (misma navegación "ir y volver"). */
  onOpenSdkOptions?: () => void;
}) {
  const [isEditingAlias, setIsEditingAlias] = useState(false);
  const [aliasInput, setAliasInput] = useState('');
  const renameProperty = useRenameProperty();

  const [isEditingBaseUrl, setIsEditingBaseUrl] = useState(false);
  const [baseUrlInput, setBaseUrlInput] = useState('');
  const updateBaseUrl = useUpdatePropertyBaseUrl();

  const [isEditingDescription, setIsEditingDescription] = useState(false);
  const [descriptionInput, setDescriptionInput] = useState('');
  const updateDescription = useUpdatePropertyDescription();

  const installTrackingSdk = useInstallTrackingSdk();
  const [showHubRemovalHelp, setShowHubRemovalHelp] = useState(false);
  // Estado real (solo lectura) del SDK para el badge — solo tiene sentido
  // para una propiedad CONECTADA (misma condición que el resto de esta
  // sección), nunca para una desconectada.
  const sdkStatus = useTrackingSdkStatus(
    property && property.daysUntilDeletion === undefined ? property.alias : null
  );

  // Cada vez que se abre con una propiedad distinta (o se cierra), arranca
  // de nuevo en modo lectura — si no, quedaba en modo edición mostrando el
  // alias de la propiedad anterior por un instante.
  useEffect(() => {
    setIsEditingAlias(false);
    setAliasInput(property?.alias ?? '');
    setIsEditingBaseUrl(false);
    setBaseUrlInput(property?.baseUrl ?? '');
    setIsEditingDescription(false);
    setDescriptionInput(property?.description ?? '');
    setShowHubRemovalHelp(false);
  }, [property?.alias, property?.baseUrl, property?.description]);

  function handleSaveAlias() {
    if (!property) return;
    const trimmed = aliasInput.trim();
    if (!trimmed || trimmed === property.alias) {
      setIsEditingAlias(false);
      return;
    }
    renameProperty.mutate(
      { alias: property.alias, newAlias: trimmed },
      {
        onSuccess: (updated) => {
          toast.success(`Renombrada a "${updated.alias}".`);
          onOpenChange(false);
        },
        onError: (error) => toast.error(error instanceof Error ? error.message : 'No se pudo renombrar la propiedad.'),
      }
    );
  }

  function handleSaveBaseUrl() {
    if (!property) return;
    const withProtocol = /^https?:\/\//i.test(baseUrlInput.trim()) ? baseUrlInput.trim() : `https://${baseUrlInput.trim()}`;
    let normalized: string;
    try {
      normalized = new URL(withProtocol).toString();
    } catch {
      toast.error('Ingresa una URL válida, por ejemplo https://tusitio.com.');
      return;
    }
    if (normalized === property.baseUrl) {
      setIsEditingBaseUrl(false);
      return;
    }
    updateBaseUrl.mutate(
      { alias: property.alias, baseUrl: normalized },
      {
        onSuccess: (updated) => {
          toast.success('Dominio actualizado.');
          setIsEditingBaseUrl(false);
          onUpdated?.({ baseUrl: updated.baseUrl });
        },
        onError: (error) => toast.error(error instanceof Error ? error.message : 'No se pudo actualizar el dominio.'),
      }
    );
  }

  function handleSaveDescription() {
    if (!property) return;
    const trimmed = descriptionInput.trim();
    if (trimmed === (property.description ?? '')) {
      setIsEditingDescription(false);
      return;
    }
    updateDescription.mutate(
      { alias: property.alias, description: trimmed },
      {
        onSuccess: (updated) => {
          toast.success('Descripción actualizada.');
          setIsEditingDescription(false);
          onUpdated?.({ description: updated.description });
        },
        onError: (error) => toast.error(error instanceof Error ? error.message : 'No se pudo actualizar la descripción.'),
      }
    );
  }

  // Pedido explícito: un único mensaje de éxito ("SDK fue instalado"), tanto
  // si ya estaba como si se acaba de instalar y publicar — el backend
  // siempre intenta publicar automáticamente cuando el único cambio es el
  // del SDK (ver gtm/sdk-install-and-publish.ts), así que en el camino feliz
  // no hace falta distinguir los dos casos acá. `installed-not-published`
  // (el workspace tenía otros cambios reales sin revisar, caso real
  // infrecuente) y `sdk-not-configured` siguen con su propio mensaje — son
  // situaciones genuinamente distintas que el usuario necesita saber.
  async function handleVerifySdk() {
    if (!property) return;
    // El SDK lo sirve el Worker del espacio activo: se asocia la propiedad a él antes de instalar (si ya lo estaba, no cambia nada).
    try {
      await linkActiveSpace(property.alias);
    } catch {
      toast.error('No se pudo asociar la propiedad al espacio activo. Inténtalo nuevamente.');
      return;
    }
    installTrackingSdk.mutate(property.alias, {
      onSuccess: (result: InstallTrackingSdkResult) => {
        switch (result.status) {
          case 'sdk-not-configured':
            toast.error('Elige un espacio activo para servir el SDK de esta propiedad e inténtalo nuevamente.');
            break;
          case 'not-needed':
            toast.info(SDK_NATIVE_ONLY);
            break;
          case 'already-installed':
          case 'installed-and-published':
            toast.success('SDK fue instalado.');
            break;
          case 'installed-not-published':
            toast.info('Instalado. Publícalo desde Aprobación.');
            break;
          case 'not-needed-hub':
            toast.info(HUB_SDK_NOT_NEEDED);
            break;
          case 'installed-on-hub':
            toast.warning(HUB_SDK_INSTALLED);
            break;
          case 'not-managed':
            toast.info(SDK_NOT_MANAGED);
            break;
          case 'role-not-confirmed':
            toast.info(`${ROLE_NOT_CONFIRMED_BANNER}.`);
            break;
        }
      },
      onError: (error) => toast.error(error instanceof Error ? error.message : 'No se pudo verificar.'),
    });
  }

  return (
    <Dialog open={property !== null} onOpenChange={onOpenChange}>
      <DialogContent aria-describedby={undefined}>
        <DialogHeader icon={Building2} variant="neutral" className="-mx-6 mb-0 border-b border-divider px-6 pb-4">
          <DialogTitle>Detalles de la propiedad</DialogTitle>
        </DialogHeader>
        {property && (
          // `pt-4`: el header cierra con su línea divisoria (`mb-0`), así que
          // el aire de abajo lo aporta el cuerpo — mismo patrón que los popups
          // de Plataformas e Instalación.
          <div className="flex flex-col gap-4 pt-4 text-sm">
            <div className="flex flex-col gap-1">
              <span className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                Contenedor
              </span>
              <span className="font-mono text-sm">{property.containerId}</span>
            </div>
            <div className="flex flex-col gap-1">
              <span className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Alias</span>
              {isEditingAlias ? (
                <div className="flex items-center gap-2">
                  <Input
                    value={aliasInput}
                    onChange={(event) => setAliasInput(event.target.value)}
                    disabled={renameProperty.isPending}
                    autoFocus
                    className="h-8"
                  />
                  <Button
                    type="button"
                    size="sm"
                    onClick={handleSaveAlias}
                    disabled={renameProperty.isPending || !aliasInput.trim()}
                  >
                    Guardar
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={renameProperty.isPending}
                    onClick={() => {
                      setIsEditingAlias(false);
                      setAliasInput(property.alias);
                    }}
                  >
                    Cancelar
                  </Button>
                </div>
              ) : (
                <div className="flex items-center gap-2">
                  <span>{property.alias}</span>
                  {isOrgAdmin && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="h-6 w-6 shrink-0"
                      onClick={() => setIsEditingAlias(true)}
                      aria-label="Editar alias"
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </Button>
                  )}
                </div>
              )}
            </div>
            {property.daysUntilDeletion === undefined && (
              <div className="flex flex-col gap-1">
                <span className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  Dominio
                </span>
                {isEditingBaseUrl ? (
                  <div className="flex items-center gap-2">
                    <Input
                      value={baseUrlInput}
                      onChange={(event) => setBaseUrlInput(event.target.value)}
                      disabled={updateBaseUrl.isPending}
                      placeholder="https://tusitio.com"
                      autoFocus
                      className="h-8"
                    />
                    <Button
                      type="button"
                      size="sm"
                      onClick={handleSaveBaseUrl}
                      disabled={updateBaseUrl.isPending || !baseUrlInput.trim()}
                    >
                      Guardar
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      disabled={updateBaseUrl.isPending}
                      onClick={() => {
                        setIsEditingBaseUrl(false);
                        setBaseUrlInput(property.baseUrl ?? '');
                      }}
                    >
                      Cancelar
                    </Button>
                  </div>
                ) : (
                  <div className="flex items-center gap-2">
                    <span className={property.baseUrl ? undefined : 'text-muted-foreground'}>
                      {property.baseUrl ?? 'Sin definir'}
                    </span>
                    {isOrgAdmin && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="h-6 w-6 shrink-0"
                        onClick={() => setIsEditingBaseUrl(true)}
                        aria-label="Editar dominio"
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </Button>
                    )}
                  </div>
                )}
              </div>
            )}
            {property.daysUntilDeletion === undefined && (
              <div className="flex flex-col gap-1">
                <span className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  Descripción
                </span>
                {isEditingDescription ? (
                  <div className="flex flex-col items-end gap-2">
                    <Textarea
                      value={descriptionInput}
                      onChange={(event) => setDescriptionInput(event.target.value)}
                      disabled={updateDescription.isPending}
                      placeholder="Qué tipo de sitio es, a qué se dedica"
                      autoFocus
                      rows={3}
                      maxLength={200}
                    />
                    <span className="text-xs text-muted-foreground">{descriptionInput.length}/200</span>
                    <div className="flex items-center gap-2">
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        disabled={updateDescription.isPending}
                        onClick={() => {
                          setIsEditingDescription(false);
                          setDescriptionInput(property.description ?? '');
                        }}
                      >
                        Cancelar
                      </Button>
                      <Button type="button" size="sm" onClick={handleSaveDescription} disabled={updateDescription.isPending}>
                        Guardar
                      </Button>
                    </div>
                  </div>
                ) : (
                  <div className="flex items-start gap-2">
                    <span className={cn('flex-1', !property.description && 'text-muted-foreground')}>
                      {property.description ?? 'Sin definir'}
                    </span>
                    {isOrgAdmin && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="h-6 w-6 shrink-0"
                        onClick={() => setIsEditingDescription(true)}
                        aria-label="Editar descripción"
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </Button>
                    )}
                  </div>
                )}
              </div>
            )}
            {property.daysUntilDeletion === undefined && property.taggingStyles && (
              <TaggingStylesField
                alias={property.alias}
                styles={property.taggingStyles}
                canEdit={isOrgAdmin}
                onSaved={(updated) => onUpdated?.({ taggingStyles: updated.taggingStyles })}
              />
            )}
            {property.daysUntilDeletion === undefined && isOrgAdmin && (
              <div className="flex flex-col gap-1">
                <span className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  Integraciones
                </span>
                <div className="flex items-center gap-2">
                  {/* El pill siempre muestra el estado real (instalado / no
                      instalado), nunca solo el botón de verificar. Pill con
                      punto de color — mismo alto que el botón de al lado. */}
                  {/* Bug real corregido (2026-09-15, hallazgo del usuario: el
                      popup mostraba solo el botón "Verificar" sin ningún
                      indicador mientras la consulta todavía estaba en vuelo
                      — se leía como "todavía no está instalado" y recién
                      después de un rato aparecía "Instalado", un delay que
                      parecía un bug. Pill neutro mientras carga, mismo alto
                      y forma que los otros dos estados. */}
                  {sdkStatus.isPending && (
                    <span className="inline-flex h-8 min-w-32 items-center justify-center gap-1.5 whitespace-nowrap rounded-full border border-border px-3 text-xs font-semibold text-muted-foreground">
                      <span className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-muted-foreground" aria-hidden="true" />
                      Verificando...
                    </span>
                  )}
                  {/* Pills de Integraciones: mismo estilo EXACTO en los dos
                      (pedido explícito, 2026-09-17) — borde neutro, texto en
                      color de texto normal, hover subrayado, centrado, misma
                      tipografía y alto. El único color es el punto de estado.
                      El nombre abre el popup; el ícono de la derecha
                      sincroniza y gira mientras trabaja. */}
                  {sdkStatus.data?.status === 'installed' && (
                    <span className="inline-flex h-8 min-w-32 items-center justify-center gap-1.5 whitespace-nowrap rounded-full border border-border px-3 text-xs font-semibold text-foreground">
                      <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-success" aria-hidden="true" />
                      <button
                        type="button"
                        onClick={() => onOpenSdkOptions?.()}
                        className="underline-offset-4 hover:underline focus-visible:underline"
                      >
                        SDK {APP_NAME}
                      </button>
                      <button
                        type="button"
                        onClick={handleVerifySdk}
                        disabled={installTrackingSdk.isPending}
                        aria-label="Sincronizar el SDK"
                        className="rounded-full p-0.5 text-foreground/70 hover:text-foreground disabled:opacity-50"
                      >
                        <RefreshCw
                          className={cn('h-3.5 w-3.5', (installTrackingSdk.isPending || sdkStatus.isFetching) && 'animate-spin')}
                          aria-hidden="true"
                        />
                      </button>
                    </span>
                  )}
                  {(sdkStatus.data?.status === 'not-installed' || sdkStatus.data?.status === 'sdk-not-configured') && (
                    <span className="inline-flex h-8 min-w-32 items-center justify-center gap-1.5 whitespace-nowrap rounded-full border border-border px-3 text-xs font-semibold text-foreground">
                      <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-destructive" aria-hidden="true" />
                      <button
                        type="button"
                        onClick={() => onOpenSdkOptions?.()}
                        className="underline-offset-4 hover:underline focus-visible:underline"
                      >
                        SDK {APP_NAME}
                      </button>
                      <button
                        type="button"
                        onClick={handleVerifySdk}
                        disabled={installTrackingSdk.isPending}
                        aria-label="Sincronizar el SDK"
                        className="rounded-full p-0.5 text-foreground/70 hover:text-foreground disabled:opacity-50"
                      >
                        <RefreshCw
                          className={cn('h-3.5 w-3.5', (installTrackingSdk.isPending || sdkStatus.isFetching) && 'animate-spin')}
                          aria-hidden="true"
                        />
                      </button>
                    </span>
                  )}
                  <PartnersSummary propertyAlias={property.alias} onOpenPartners={onOpenPartners} />
                </div>
                {/* Contenedor receptor de un par: el SDK no aplica y no se
                    ofrece «Verificar SDK» (ver src/gtm/tracking-sdk-hub.ts). */}
                {sdkStatus.data?.status === 'not-needed-hub' && (
                  <p className="text-xs text-muted-foreground">{HUB_SDK_NOT_NEEDED}</p>
                )}
                {sdkStatus.data?.status === 'not-managed' && (
                  <p className="text-xs text-muted-foreground">{SDK_NOT_MANAGED}</p>
                )}
                {sdkStatus.data?.status === 'not-needed' && (
                  <p className="text-xs text-muted-foreground">{SDK_NATIVE_ONLY}</p>
                )}
                {sdkStatus.data?.status === 'installed-on-hub' && (
                  <div
                    role="alert"
                    className="flex flex-col gap-2 rounded-md border border-warning/40 bg-warning-subtle px-3 py-2 text-xs text-warning-subtle-foreground"
                  >
                    <span>{HUB_SDK_INSTALLED}</span>
                    {showHubRemovalHelp ? (
                      <span>{HUB_SDK_REMOVAL_HELP}</span>
                    ) : (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="self-start"
                        onClick={() => setShowHubRemovalHelp(true)}
                      >
                        Ver cómo quitarlo
                      </Button>
                    )}
                  </div>
                )}
              </div>
            )}
            {property.daysUntilDeletion === undefined && <ContainerRoleSection alias={property.alias} />}
            <div className="flex flex-col gap-1">
              <span className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                GTM
              </span>
              <span>{property.containerPublicId ?? property.accountId}</span>
            </div>
            {property.daysUntilDeletion === undefined && <ValidationFrequencyField propertyAlias={property.alias} />}
            {property.daysUntilDeletion !== undefined && (
              <div className="flex flex-col gap-1">
                <span className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  Se borra definitivamente en
                </span>
                <span>
                  {property.daysUntilDeletion} {property.daysUntilDeletion === 1 ? 'día' : 'días'} si no se reconecta
                </span>
              </div>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

/** Validación automática de los eventos publicados de la propiedad (validación en vivo del Catálogo). */
function ValidationFrequencyField({ propertyAlias }: { propertyAlias: string }) {
  const { hasAtLeast } = useMyPropertyRole(propertyAlias);
  return (
    <div className="flex flex-col gap-1">
      <span className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Validación automática</span>
      <PropertyValidationFrequency propertyAlias={propertyAlias} canEdit={hasAtLeast('editor')} />
    </div>
  );
}
