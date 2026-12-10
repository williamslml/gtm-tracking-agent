'use client';

/**
 * Escritorio: agregar a GTM Tracking Agent un contenedor sincronizado, o quitarlo. No hay
 * cuentas de servicio: se trabaja con la cuenta de Google de la persona.
 */
import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { useSetupProperty } from '../hooks/use-gtm-onboarding';
import { useInstallTrackingSdk, useTrackingSdkStatus } from '../hooks/use-property-lifecycle';
import { HUB_SDK_INSTALLED, HUB_SDK_NOT_NEEDED, SDK_NATIVE_ONLY, SDK_NOT_MANAGED } from '../lib/tracking-sdk-hub-copy';
import { api } from '../lib/api-client';
import { normalizeBaseUrl } from '../lib/base-url';
import type { GtmProperty } from '../lib/types';
import { useOrganizationContainerRoles } from '../hooks/use-container-role';
import { hubOf } from '../lib/property-pairs';
import { PartnersPanel } from './partners-panel';
import { ContainerRoleForm, ROLE_NOT_CONFIRMED_BANNER } from './container-role-form';
import { ContainerRoleSection } from './container-role-section';
import { TaggingStylesField } from './tagging-styles-field';
import { PropertyAnalyticsLink } from './property-analytics-link';
import { Badge } from './ui/badge';
import { Button } from './ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from './ui/dialog';
import { Input } from './ui/input';
import { Label } from './ui/label';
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
import { errorMessage as message } from '../lib/error-message';
import { APP_NAME } from '../lib/app-name';

interface Container {
  accountId: string;
  containerId: string;
  name: string;
  publicId: string;
}

function RemoveProperty({ alias }: { alias: string }) {
  const queryClient = useQueryClient();
  const remove = useMutation({
    mutationFn: () => api.post(`/properties/${encodeURIComponent(alias)}/disconnect`),
    onSuccess: () => {
      toast.success(`Quitaste ${alias}.`);
      void queryClient.invalidateQueries({ queryKey: ['properties'] });
      // Quitarla la pasa a la lista de desconectadas (mismo caso que useDisconnectProperty).
      void queryClient.invalidateQueries({ queryKey: ['disconnected-properties'] });
    },
    onError: (error) => toast.error(message(error, 'No se pudo quitar la propiedad.')),
  });

  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button type="button" size="sm" variant="ghost" disabled={remove.isPending} aria-label={`Quitar ${alias}`}>
          Quitar
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            ¿Quitar {alias} de {APP_NAME}?
          </AlertDialogTitle>
          <AlertDialogDescription>
            {APP_NAME} dejará de trabajar con esta propiedad. En GTM no cambia nada. Si no la vuelves a agregar, su historial en
            {APP_NAME} se elimina más adelante.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancelar</AlertDialogCancel>
          <AlertDialogAction onClick={() => remove.mutate()}>Quitar</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function AddProperty({ container }: { container: Container }) {
  const [open, setOpen] = useState(false);
  const [alias, setAlias] = useState(container.name);
  const [site, setSite] = useState('');
  // Paso 2 tras agregarlo: «¿Qué hace este contenedor?», prellenado con la detección.
  const [addedAlias, setAddedAlias] = useState<string | null>(null);
  const setup = useSetupProperty();

  function submit(event: React.FormEvent) {
    event.preventDefault();
    const baseUrl = normalizeBaseUrl(site);
    if (!baseUrl) {
      toast.error('Ingresa una URL válida, por ejemplo https://tusitio.com.');
      return;
    }
    setup.mutate(
      { alias: alias.trim(), accountId: container.accountId, containerId: container.containerId, baseUrl },
      {
        onSuccess: (property) => {
          toast.success(`Agregaste ${property.alias}. Ahora elige qué hace.`);
          setAddedAlias(property.alias);
        },
        onError: (error) => toast.error(message(error, 'No se pudo agregar la propiedad.')),
      }
    );
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setAddedAlias(null);
      }}
    >
      <DialogTrigger asChild>
        <Button type="button" size="sm" variant="outline" aria-label={`Agregar ${container.name}`}>
          Agregar
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            Agregar {container.publicId} a {APP_NAME}
          </DialogTitle>
          <DialogDescription>
            Después eliges qué hace la propiedad y su estilo de etiquetado. Si tiene el rol constructor y usa el SDK
            de {APP_NAME}, se instala y se publica solo.
          </DialogDescription>
        </DialogHeader>
        {addedAlias ? (
          <ContainerRoleForm
            alias={addedAlias}
            autoDetect
            askTaggingStyles
            onSaved={() => {
              setOpen(false);
              setAddedAlias(null);
            }}
          />
        ) : (
          <form className="space-y-4" onSubmit={submit}>
            <div className="space-y-1.5">
              <Label htmlFor={`alias-${container.containerId}`}>Nombre en {APP_NAME}</Label>
              <Input
                id={`alias-${container.containerId}`}
                value={alias}
                onChange={(event) => setAlias(event.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor={`site-${container.containerId}`}>Dirección del sitio</Label>
              <Input
                id={`site-${container.containerId}`}
                placeholder="https://tusitio.com"
                value={site}
                onChange={(event) => setSite(event.target.value)}
              />
            </div>
            <div className="flex justify-end">
              <Button type="submit" size="sm" disabled={setup.isPending || !alias.trim() || !site.trim()}>
                {setup.isPending ? 'Agregando…' : 'Agregar contenedor'}
              </Button>
            </div>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}

/** Rol, alcance y de quién recibe eventos (mismo formulario que el alta). */
function PropertyRole({ alias }: { alias: string }) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button type="button" size="sm" variant="outline" aria-label={`Rol de ${alias}`}>
          Rol
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Rol de {alias}</DialogTitle>
          <DialogDescription>Qué hace esta propiedad en el sitio y dónde aplica.</DialogDescription>
        </DialogHeader>
        {open && <ContainerRoleSection alias={alias} />}
      </DialogContent>
    </Dialog>
  );
}

/** Las plataformas de destino (analítica y anuncios) a las que puede enviar la propiedad. */
function PropertyPlatforms({ alias }: { alias: string }) {
  const [open, setOpen] = useState(false);
  const policy = useOrganizationContainerRoles().data?.roles;
  // Si este contenedor solo captura, las plataformas son las de su hub.
  const hub = hubOf(policy, alias) ?? alias;
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button type="button" size="sm" variant="outline" aria-label={`Plataformas de ${alias}`}>
          Plataformas
        </Button>
      </DialogTrigger>
      <DialogContent aria-describedby={undefined}>
        {hub !== alias && (
          <p className="mb-2 text-xs text-muted-foreground">Esta propiedad tiene el rol constructor. Las plataformas se configuran en {hub}, que tiene el rol distribuidor.</p>
        )}
        {open && <PartnersPanel propertyAlias={hub} onBack={() => setOpen(false)} />}
      </DialogContent>
    </Dialog>
  );
}

/** Texto del estado del SDK en un contenedor, sin tocar GTM. */
function sdkStatusText(status: string | undefined): string {
  switch (status) {
    case 'installed': return 'El SDK está instalado en este contenedor.';
    case 'not-installed': return 'El SDK todavía no está instalado en este contenedor.';
    case 'sdk-not-configured': return 'El SDK todavía no está disponible. Inténtalo nuevamente más tarde.';
    case 'not-needed': return SDK_NATIVE_ONLY;
    case 'not-needed-hub': return HUB_SDK_NOT_NEEDED;
    case 'installed-on-hub': return HUB_SDK_INSTALLED;
    case 'not-managed': return SDK_NOT_MANAGED;
    case 'role-not-confirmed': return ROLE_NOT_CONFIRMED_BANNER;
    default: return 'Consultando el estado del SDK…';
  }
}

/** Estado del SDK de seguimiento y «Verificar SDK», que lo instala y lo publica si falta. */
function PropertySdk({ alias }: { alias: string }) {
  const [open, setOpen] = useState(false);
  const status = useTrackingSdkStatus(open ? alias : null);
  const install = useInstallTrackingSdk();
  const verify = () => install.mutate(alias, {
    onSuccess: (result) => {
      if (result.status === 'installed-and-published' || result.status === 'already-installed') toast.success('SDK fue instalado.');
      else if (result.status === 'installed-not-published') toast.info('Instalado. Publícalo desde Aprobación.');
      else toast.info(sdkStatusText(result.status));
    },
    onError: (error) => toast.error(error instanceof Error ? error.message : 'No se pudo verificar.'),
  });
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button type="button" size="sm" variant="outline" aria-label={`SDK de ${alias}`}>SDK</Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>SDK de {alias}</DialogTitle>
          <DialogDescription>El código de seguimiento que cargan las páginas del sitio.</DialogDescription>
        </DialogHeader>
        <p role="status" className="text-sm text-muted-foreground">
          {status.isError ? 'No se pudo consultar el estado del SDK.' : sdkStatusText(status.data?.status)}
        </p>
        <Button type="button" size="sm" disabled={install.isPending} onClick={verify}>
          {install.isPending ? 'Verificando…' : 'Verificar SDK'}
        </Button>
      </DialogContent>
    </Dialog>
  );
}

/** Forma de etiquetar del contenedor: código de seguimiento, etiquetas directas de Tag Manager o las dos. */
function PropertyTagging({ property }: { property: GtmProperty }) {
  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button type="button" size="sm" variant="outline" aria-label={`Etiquetado de ${property.alias}`}>
          Etiquetado
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Etiquetado de {property.alias}</DialogTitle>
          <DialogDescription>Elige cómo se arman los eventos nuevos en esta propiedad.</DialogDescription>
        </DialogHeader>
        <TaggingStylesField alias={property.alias} styles={property.taggingStyles} canEdit />
      </DialogContent>
    </Dialog>
  );
}

export function DesktopPropertyAction({ container, properties }: { container: Container; properties: GtmProperty[] }) {
  const property = properties.find(
    (item) => item.accountId === container.accountId && item.containerId === container.containerId
  );
  if (!property) return <AddProperty container={container} />;
  return (
    <span className="flex items-center gap-2">
      <Badge variant="success">
        En {APP_NAME}: {property.alias}
      </Badge>
      <PropertyRole alias={property.alias} />
      <PropertyPlatforms alias={property.alias} />
      <PropertyTagging property={property} />
      <PropertySdk alias={property.alias} />
      <PropertyAnalyticsLink alias={property.alias} />
      <RemoveProperty alias={property.alias} />
    </span>
  );
}
