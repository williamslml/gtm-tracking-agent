'use client';

import { useState } from 'react';
import { toast } from 'sonner';
import { AlertTriangle, Layers } from 'lucide-react';
import { useModelConfig } from '../hooks/use-model-config';
import { useProperties } from '../hooks/use-properties';
import { useDisconnectProperty } from '../hooks/use-property-lifecycle';
import { useOrganizationGoogleConnection } from '../hooks/use-organization-google-connection';
import { OnboardingWizard, GoogleConnectionClaimer } from './onboarding-wizard';
import { TagPlacementPolicyCard } from './tag-placement-policy-card';
import { SettingsSection } from './settings-section';
import { authClient } from '../lib/auth-client';
import { isDesktopRuntime } from '../lib/backend-fetch';
import { ChatGptConnection } from './chatgpt-connection';
import { PROVIDER_LABEL } from '../lib/ai-provider';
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
import { Button } from './ui/button';
import { Card } from './ui/card';
import { Dialog, DialogContent } from './ui/dialog';
import { PartnersPanel } from './partners-panel';
import { SdkInstallOptions } from './sdk-install-options';
import { Skeleton } from './ui/skeleton';
import { ErrorState } from './error-state';
import type { GtmProperty } from '../lib/types';
import { PropertyInfoDialog } from './property-info-dialog';
import { PropertyTableHeader, DisconnectedPropertiesSection } from './disconnected-properties';
import { ConnectionForm } from './connection-form';

/**
 * Fila de propiedad conectada — ya no ofrece ningún override por-persona
 * (se sacó el modelo de credencial OAuth por-propiedad).
 * Todas las propiedades editan/publican SIEMPRE con las Service Accounts
 * compartidas; lo único que varía por propiedad es si sigue conectada o no.
 * Solo owner/admin de organización puede desconectar (mismo gate que el
 * backend, `requireOrgAdmin` — una propiedad es de TODA la organización, no
 * de quien la tocó).
 */
function PropertyCredentialRow({
  property,
  isOrgAdmin,
  onShowInfo,
}: {
  property: GtmProperty;
  isOrgAdmin: boolean;
  onShowInfo: (property: GtmProperty) => void;
}) {
  const disconnectProperty = useDisconnectProperty();

  function handleDisconnect() {
    disconnectProperty.mutate(property.alias, {
      onSuccess: ({ revokeFailures }) => {
        if (revokeFailures.length > 0) {
          toast.warning(`"${property.alias}" desconectada, pero no se pudo revocar el acceso en GTM.`);
        } else {
          toast.success(`"${property.alias}" desconectada. Puedes reconectarla cuando quieras.`);
        }
      },
      onError: (error) => toast.error(error instanceof Error ? error.message : 'No se pudo desconectar la propiedad.'),
    });
  }

  return (
    <div className="grid grid-cols-[1fr_auto_96px] items-center gap-4 px-5 py-3.5 text-sm">
      <button
        type="button"
        onClick={() => onShowInfo(property)}
        className="truncate text-left font-mono text-sm font-medium text-foreground transition hover:text-primary hover:underline"
      >
        {property.alias}
      </button>
      <span className="flex items-center gap-1.5 whitespace-nowrap text-muted-foreground">
        <span className="h-2 w-2 shrink-0 rounded-full bg-success" aria-hidden="true" />
        Conectada
      </span>
      {isOrgAdmin ? (
        <AlertDialog>
          <AlertDialogTrigger asChild>
            <button
              type="button"
              disabled={disconnectProperty.isPending}
              className="justify-self-end text-sm font-medium text-foreground transition hover:underline disabled:opacity-50"
            >
              Desconectar
            </button>
          </AlertDialogTrigger>
          <AlertDialogContent>
            <AlertDialogHeader icon={AlertTriangle}>
              <AlertDialogTitle>¿Desconectar "{property.alias}"?</AlertDialogTitle>
              <AlertDialogDescription>
                Deja de estar disponible en el chat y se revoca el acceso del agente en GTM. Puedes reconectarla cuando
                quieras.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Cancelar</AlertDialogCancel>
              <AlertDialogAction onClick={handleDisconnect}>Desconectar</AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      ) : (
        <span />
      )}
    </div>
  );
}

/**
 * Conexión de Google DE LA ORGANIZACIÓN activa, no de la persona
 * (ARCHITECTURE.md 13.7 — cada organización tiene la suya, independiente de
 * quién la usó, mismo criterio que una Slack App instalada en el workspace).
 * Se muestra SIEMPRE, incluso sin conexión: hay un estado real posible de
 * "propiedades conectadas y funcionando, pero sin fila de conexión" (una
 * organización que no ganó el desempate del backfill de esta migración, ver
 * DATABASE.md) que necesita este aviso para que un admin la reconecte —
 * `EmptyGtmState` (más abajo) solo cubre el caso de "tampoco hay
 * propiedades", que es un caso distinto.
 */
function OrganizationGoogleConnectionCard({ isOrgAdmin }: { isOrgAdmin: boolean }) {
  const { connection, disconnectConnection } = useOrganizationGoogleConnection();

  if (!connection) return null;

  if (!connection.connected) {
    // Sin nada que mostrar para quien no puede resolverlo — el aviso de
    // "pídele a un owner/admin" ya vive en el `extra` de SettingsSection.
    if (!isOrgAdmin) return null;
    return (
      <Card className="flex items-center justify-between gap-3 p-5">
        <div className="flex items-center gap-3">
          <Layers className="h-5 w-5 shrink-0 text-muted-foreground" />
          <div className="flex flex-col">
            <span className="text-sm font-semibold text-foreground">Sin cuenta de Google conectada</span>
            <span className="text-xs text-muted-foreground">
              Conecta la cuenta de Google de esta organización para administrar GTM.
            </span>
          </div>
        </div>
        <OnboardingWizard variant="cta" />
      </Card>
    );
  }

  function handleDisconnect() {
    disconnectConnection.mutate(undefined, {
      onSuccess: () => toast.success('Cuenta de Google desconectada de esta organización.'),
      onError: (error) =>
        toast.error(error instanceof Error ? error.message : 'No se pudo desconectar la cuenta de Google.'),
    });
  }

  return (
    <Card className="flex flex-col gap-3 p-5">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <Layers className="h-5 w-5 shrink-0 text-muted-foreground" />
          <div className="flex flex-col">
            <span className="text-sm font-semibold text-foreground">
              {connection.email ?? 'Cuenta de Google conectada'}
            </span>
            <span className="flex items-center gap-1.5 text-xs text-success">
              <span className="h-1.5 w-1.5 rounded-full bg-success" aria-hidden="true" />
              Conectada
            </span>
          </div>
        </div>
        {isOrgAdmin && (
          <AlertDialog>
            <AlertDialogTrigger asChild>
              <button
                type="button"
                disabled={disconnectConnection.isPending}
                className="text-sm font-medium text-foreground transition hover:underline disabled:opacity-50"
              >
                Desconectar
              </button>
            </AlertDialogTrigger>
            <AlertDialogContent>
              <AlertDialogHeader icon={AlertTriangle}>
                <AlertDialogTitle>¿Desconectar la cuenta de Google de esta organización?</AlertDialogTitle>
                <AlertDialogDescription>
                  Se revoca el acceso en GTM de las propiedades conectadas de esta organización y quedan desconectadas.
                  No afecta a tus otras organizaciones ni a tu inicio de sesión.
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>Cancelar</AlertDialogCancel>
                <AlertDialogAction onClick={handleDisconnect}>Desconectar</AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        )}
      </div>
      {connection.connectedByIsMember === false && (
        <p className="rounded-lg border border-border bg-muted p-3 text-xs text-muted-foreground">
          Quien conectó esta cuenta ya no es parte de la organización. Si hace falta reemplazarla, cualquier
          propietario o administrador puede reconectarla.
        </p>
      )}
      {connection.isLegacyLoginAccount && (
        <p className="rounded-lg border border-border bg-muted p-3 text-xs text-muted-foreground">
          Esta conexión todavía usa el acceso heredado de una cuenta de inicio de sesión. Para independizarla del todo,
          reconéctala.
        </p>
      )}
    </Card>
  );
}

/** Estado vacío ("State0" del mockup UI-ajustes.html) — nada conectado todavía, un solo llamado a la acción centrado, en su propia tarjeta. Solo para owner/admin, que es quien puede resolverlo. */
function EmptyGtmState() {
  return (
    <Card className="flex flex-col items-center gap-4 px-6 py-12 text-center">
      <div className="flex h-14 w-14 items-center justify-center rounded-full bg-muted text-muted-foreground">
        <Layers className="h-6 w-6" />
      </div>
      <div className="flex flex-col gap-1">
        <h3 className="text-sm font-medium text-foreground">Conecta GTM</h3>
        <p className="max-w-sm text-sm text-muted-foreground">
          Para empezar, conecta la cuenta de Google de esta organización con permisos de administrador.
        </p>
      </div>
      <OnboardingWizard variant="cta" />
    </Card>
  );
}

/**
 * Tarjeta única con "Propiedades activas" (o el botón dashed para configurar
 * la primera, si todavía no hay ninguna) y "Propiedades inactivas" debajo —
 * calcado del mockup UI-ajustes.html (showState1/showState3): las dos listas
 * viven en la MISMA tarjeta, no en tarjetas separadas.
 */
function PropertiesCard({
  properties,
  isOrgAdmin,
  onShowInfo,
}: {
  properties: GtmProperty[];
  isOrgAdmin: boolean;
  onShowInfo: (property: GtmProperty) => void;
}) {
  return (
    <Card className="flex flex-col gap-6 p-6">
      {properties.length > 0 ? (
        <div className="flex flex-col gap-3">
          <div className="flex items-center justify-between gap-3">
            <h3 className="text-sm font-medium text-foreground">Propiedades activas</h3>
            {isOrgAdmin && <OnboardingWizard variant="icon" />}
          </div>
          <div className="overflow-hidden rounded-lg border border-border">
            <PropertyTableHeader />
            <div className="divide-y divide-border">
              {properties.map((property) => (
                <PropertyCredentialRow
                  key={property.alias}
                  property={property}
                  isOrgAdmin={isOrgAdmin}
                  onShowInfo={onShowInfo}
                />
              ))}
            </div>
          </div>
        </div>
      ) : (
        isOrgAdmin && <OnboardingWizard variant="dashed" />
      )}

      <DisconnectedPropertiesSection isOrgAdmin={isOrgAdmin} />
    </Card>
  );
}

/** Proveedor y modelo de IA del chat. Se usa en la web y en escritorio. */
export function AiModelSection() {
  const { data: modelConfig, isLoading } = useModelConfig();
  const [editing, setEditing] = useState(false);

  if (isLoading) return <Skeleton className="h-24 w-full" />;

  return (
    <SettingsSection
      title="Modelo de IA"
      description={
        isDesktopRuntime()
          ? 'Habilita el chat con tu suscripción de ChatGPT o con la API key de un proveedor.'
          : 'Elige el proveedor de inteligencia artificial e ingresa tu API key para habilitar el chat.'
      }
    >
      {modelConfig?.connected && !editing ? (
        <div className="flex items-center justify-between gap-3">
          <div className="flex min-w-0 flex-col gap-1 text-sm">
            <span className="font-medium">{PROVIDER_LABEL[modelConfig.provider]}</span>
            <span className="truncate text-muted-foreground">
              {modelConfig.selectedModel} · {modelConfig.maskedApiKey}
            </span>
          </div>
          <Button variant="outline" size="sm" className="shrink-0" onClick={() => setEditing(true)}>
            Cambiar
          </Button>
        </div>
      ) : (
        <div className="flex flex-col gap-6">
          {isDesktopRuntime() && <ChatGptConnection onSaved={() => setEditing(false)} />}
          <ConnectionForm onSaved={() => setEditing(false)} />
        </div>
      )}
    </SettingsSection>
  );
}

export function ConnectionPanel() {
  const { isLoading, isError, error, refetch } = useModelConfig();
  const { data: properties, isLoading: isPropertiesLoading } = useProperties();
  const { connection } = useOrganizationGoogleConnection();
  const { data: activeMemberRole } = authClient.useActiveMemberRole();
  const isOrgAdmin = activeMemberRole?.role === 'owner' || activeMemberRole?.role === 'admin';
  const [infoProperty, setInfoProperty] = useState<GtmProperty | null>(null);
  // Popup de Partners (navegación "ir y volver" con el detalle de la propiedad).
  const [partnersProperty, setPartnersProperty] = useState<GtmProperty | null>(null);
  // Popup de instalación del SDK (misma navegación "ir y volver", nunca apilado).
  const [sdkOptionsProperty, setSdkOptionsProperty] = useState<GtmProperty | null>(null);

  if (isLoading) {
    return (
      <div className="flex flex-col gap-4">
        <Skeleton className="h-24 w-full" />
        <Skeleton className="h-24 w-full" />
      </div>
    );
  }

  if (isError) {
    return (
      <ErrorState
        message={error instanceof Error ? error.message : 'No se pudo cargar la conexión.'}
        onRetry={() => refetch()}
      />
    );
  }

  const hasNoProperties = !isPropertiesLoading && (properties?.length ?? 0) === 0;

  return (
    <div className="flex flex-col gap-12">
      {/* `?googleOrgConnection=1` se procesa UNA sola vez acá, no en cada
          <OnboardingWizard> (se montan varios en esta página y cada uno duplicaba
          el claim y su toast) — ver GoogleConnectionClaimer. */}
      <GoogleConnectionClaimer />
      <AiModelSection />

      <SettingsSection
        title="GTM"
        description="Conecta y administra tus propiedades. Requiere permisos de administrador en la cuenta de GTM."
        cardless
        extra={
          // Solo para quien no puede resolverlo — para el admin ya alcanza con
          // la tarjeta "Conecta Tag Manager" (EmptyGtmState) de al lado, este
          // aviso ahí quedaba redundante.
          hasNoProperties && !isOrgAdmin ? (
            <p className="mt-4 rounded-lg border border-border bg-muted p-3 text-xs text-muted-foreground">
              Todavía no hay ninguna propiedad de GTM conectada. Pídele a un propietario o
              administrador de tu organización que conecte una.
            </p>
          ) : undefined
        }
      >
        <div className="flex flex-col gap-6">
          <OrganizationGoogleConnectionCard isOrgAdmin={isOrgAdmin} />

          {hasNoProperties ? (
            // Sin nada conectado todavía, solo el admin (que es quien puede
            // resolverlo) ve algo acá — y lo que ve depende de si esta
            // organización YA tiene su conexión de Google: con conexión,
            // directo a la tarjeta de propiedades con el botón de "+"
            // (mockup showState1); sin conexión, el estado vacío que pide
            // vincular primero (showState0).
            isOrgAdmin &&
            (connection?.connected ? (
              <PropertiesCard properties={[]} isOrgAdmin={isOrgAdmin} onShowInfo={setInfoProperty} />
            ) : (
              <EmptyGtmState />
            ))
          ) : (
            <PropertiesCard properties={properties ?? []} isOrgAdmin={isOrgAdmin} onShowInfo={setInfoProperty} />
          )}
        </div>
      </SettingsSection>

      <TagPlacementPolicyCard />

      <PropertyInfoDialog
        property={infoProperty}
        isOrgAdmin={isOrgAdmin}
        onOpenChange={(open) => !open && setInfoProperty(null)}
        onUpdated={(updates) => setInfoProperty((prev) => (prev ? { ...prev, ...updates } : prev))}
        onOpenPartners={() => {
          // Navegación "ir y volver": el detalle se cierra y se abre Partners.
          setPartnersProperty(infoProperty);
          setInfoProperty(null);
        }}
        onOpenSdkOptions={() => {
          // Misma navegación: el detalle se cierra y se abre la instalación.
          setSdkOptionsProperty(infoProperty);
          setInfoProperty(null);
        }}
      />

      <Dialog
        open={partnersProperty !== null}
        onOpenChange={(open) => {
          if (!open) {
            setInfoProperty(partnersProperty);
            setPartnersProperty(null);
          }
        }}
      >
        <DialogContent aria-describedby={undefined}>
          {partnersProperty && (
            <PartnersPanel
              propertyAlias={partnersProperty.alias}
              onBack={() => {
                setInfoProperty(partnersProperty);
                setPartnersProperty(null);
              }}
            />
          )}
        </DialogContent>
      </Dialog>

      <Dialog
        open={sdkOptionsProperty !== null}
        onOpenChange={(open) => {
          if (!open) {
            setInfoProperty(sdkOptionsProperty);
            setSdkOptionsProperty(null);
          }
        }}
      >
        <DialogContent aria-describedby={undefined}>
          {sdkOptionsProperty && (
            <SdkInstallOptions
              propertyAlias={sdkOptionsProperty.alias}
              onBack={() => {
                setInfoProperty(sdkOptionsProperty);
                setSdkOptionsProperty(null);
              }}
            />
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}

