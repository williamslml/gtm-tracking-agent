'use client';

/**
 * Propiedades desconectadas que todavía se pueden recuperar.
 */
import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { CheckCircle2, Loader2, XCircle } from 'lucide-react';
import { useDisconnectedProperties, useReconnectProperty, type DisconnectedProperty, type TrackingSdkStatus } from '../hooks/use-property-lifecycle';
import { api } from '../lib/api-client';
import { PropertyInfoDialog } from './property-info-dialog';

/** Encabezado de la tabla de propiedades (PROPIEDAD / ESTADO / ACCIÓN) — calcado del mockup UI-ajustes.html (.list-header), reusado por la lista activa y la inactiva para que las columnas queden alineadas entre las dos tablas. */
export function PropertyTableHeader() {
  return (
    <div className="grid grid-cols-[1fr_auto_96px] items-center gap-4 bg-muted/50 px-5 py-2.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
      <span>Propiedad</span>
      <span>Estado</span>
      <span className="text-right">Acción</span>
    </div>
  );
}

/** Propiedades desconectadas de la organización activa — "así como me permite agregar, debe permitirme eliminar" incluye poder deshacerlo. Solo owner/admin de organización (mismo gate que el backend, `requireOrgAdmin`). Mismo patrón de tabla que la lista activa (UI-ajustes.html), para que ambas queden visualmente idénticas salvo el color del estado. */
// Cada cuánto reconsulta GET .../sdk-install mientras espera que la
// instalación proactiva en segundo plano (gtm/routes.ts) termine, y cuántas
// veces como máximo — 20 x 1.5s = 30s, generoso contra el ciclo real
// (crear workspace, tag, trigger, versión, publicar) sin bloquear para
// siempre si algo se cuelga; a los 30s se sigue mostrando éxito igual, la
// reconexión en sí ya pasó, el SDK queda como "no instalado" en el badge
// hasta que alguien apriete "Verificar" a mano.
const SDK_POLL_INTERVAL_MS = 1500;

const SDK_POLL_MAX_ATTEMPTS = 20;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function pollUntilSdkInstalled(alias: string): Promise<void> {
  for (let attempt = 0; attempt < SDK_POLL_MAX_ATTEMPTS; attempt++) {
    await sleep(SDK_POLL_INTERVAL_MS);
    const status = await api.get<TrackingSdkStatus>(`/properties/${alias}/sdk-install`).catch(() => null);
    if (status?.status !== 'not-installed') return;
  }
}

export function DisconnectedPropertiesSection({ isOrgAdmin }: { isOrgAdmin: boolean }) {
  const { data: disconnectedProperties } = useDisconnectedProperties(isOrgAdmin);
  const reconnectProperty = useReconnectProperty();
  const queryClient = useQueryClient();
  const [infoProperty, setInfoProperty] = useState<DisconnectedProperty | null>(null);

  if (!isOrgAdmin || !disconnectedProperties || disconnectedProperties.length === 0) return null;

  // Bug real corregido (2026-09-15, hallazgo del usuario: "sale un toast que
  // da a entender que no se puede, y después sale 'reconectada'"): acá había
  // un `toast.info` fijo, aparte del de éxito — dos toasts para una sola
  // acción, y el primero (con tono de aviso/bloqueo) desaparecía solo antes
  // de que el de éxito llegara, así que se leía como un error. Pedido
  // explícito del usuario: un solo toast que arranca en estado de carga
  // (ícono `Loader2` girando, mismo patrón que `publish-confirm-dialog.tsx`)
  // con ese mensaje — la reconexión en sí ahora es rápida (el backend ya no
  // bloquea el response con el ciclo completo de instalar+publicar el SDK,
  // ver gtm/routes.ts), así que "reconectada" aparece apenas se otorgan los
  // permisos. Recién DESPUÉS se chequea el estado real del SDK: si todavía
  // no está instalado (la instalación en segundo plano sigue en curso), el
  // mismo toast pasa a "Configurando SDK..." y hace polling corto hasta que
  // el badge real diga `installed` — pedido explícito: "debe salir siempre
  // y cuando detecte que no está instalado". Si ya estaba instalado (o el
  // SDK no está configurado en este ambiente), nunca se muestra ese texto
  // intermedio — va directo al mensaje final.
  async function handleReconnect(alias: string) {
    // Bug real corregido (2026-09-15, hallazgo del usuario: "salió
    // 'reconectada' pero no salió con el check, salió con el spinner"):
    // sonner reusa el toast por `id`, pero si un `icon` custom quedó seteado
    // en la última llamada de carga, no se reemplaza solo al pasar a
    // éxito/error — hay que pasar el ícono correcto EXPLÍCITO en cada
    // llamada, nunca confiar en que el de éxito/error por defecto vuelva
    // solo.
    const loadingIcon = <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />;
    const toastId = toast.loading('Usa una cuenta de Google con acceso de administrador.', { icon: loadingIcon });
    try {
      await reconnectProperty.mutateAsync(alias);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'No se pudo reconectar la propiedad.', {
        id: toastId,
        icon: <XCircle className="h-4 w-4" aria-hidden="true" />,
      });
      return;
    }

    const status = await api.get<TrackingSdkStatus>(`/properties/${alias}/sdk-install`).catch(() => null);
    if (status?.status === 'not-installed') {
      toast.loading('Configurando SDK...', { id: toastId, icon: loadingIcon });
      await pollUntilSdkInstalled(alias);
      queryClient.invalidateQueries({ queryKey: ['tracking-sdk-status', alias] });
    }

    toast.success(`"${alias}" reconectada.`, {
      id: toastId,
      icon: <CheckCircle2 className="h-4 w-4" aria-hidden="true" />,
    });
  }

  return (
    <div className="flex flex-col gap-3">
      <h3 className="text-sm font-medium text-foreground">Propiedades inactivas</h3>
      <div className="overflow-hidden rounded-lg border border-border">
        <PropertyTableHeader />
        <div className="divide-y divide-border">
          {disconnectedProperties.map((property) => (
            <div key={property.alias} className="grid grid-cols-[1fr_auto_96px] items-center gap-4 px-5 py-3.5 text-sm">
              <button
                type="button"
                onClick={() => setInfoProperty(property)}
                className="truncate text-left font-mono text-sm font-medium text-foreground transition hover:text-primary hover:underline"
              >
                {property.alias}
              </button>
              <span className="flex items-center gap-1.5 whitespace-nowrap text-muted-foreground">
                <span className="h-2 w-2 shrink-0 rounded-full bg-destructive" aria-hidden="true" />
                Desconectada
              </span>
              <button
                type="button"
                onClick={() => handleReconnect(property.alias)}
                disabled={reconnectProperty.isPending}
                className="justify-self-end text-sm font-medium text-foreground transition hover:underline disabled:opacity-50"
              >
                Reconectar
              </button>
            </div>
          ))}
        </div>
      </div>

      <PropertyInfoDialog
        property={infoProperty}
        isOrgAdmin={isOrgAdmin}
        onOpenChange={(open) => !open && setInfoProperty(null)}
      />
    </div>
  );
}
