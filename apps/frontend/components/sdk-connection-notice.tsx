'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { useActiveProperties } from '../hooks/use-active-properties';
import { useTrackingSdkStatus } from '../hooks/use-property-lifecycle';
import { useMyPropertyRole } from '../hooks/use-my-property-role';

/** Intervalo para re-disparar el aviso mientras el SDK no está instalado.
 *  El rechequeo del estado en sí lo maneja `refetchInterval` del hook
 *  (`useTrackingSdkStatus`): 5 min sin instalar (lectura de DB, sin llamadas
 *  a GTM) y 1 h ya instalado. */
const NOT_INSTALLED_INTERVAL = 5 * 60 * 1000;
const TOAST_ID = 'sdk-not-installed';

/** Aviso global que se re-dispara cada 5 minutos mientras el SDK no esté
 *  instalado en la propiedad actual. Cubre todas las rutas (vive en
 *  AppShell). No tiene nada que ver con plataformas: se ignora
 *  `sdk-not-configured` y no mira `platform-consents` ni `platform-status`.
 *
 *  Montaje: `<Suspense fallback={null}><SdkConnectionNotice /></Suspense>`
 *  en `app-shell.tsx` junto a `VerifyEmailBanner`. */
export function SdkConnectionNotice() {
  const router = useRouter();
  const { currentAlias } = useActiveProperties();
  const sdkStatus = useTrackingSdkStatus(currentAlias);
  const { hasAtLeast } = useMyPropertyRole(currentAlias);

  const alias = currentAlias;
  const status = sdkStatus.data?.status;
  const canInstall = hasAtLeast('editor');

  useEffect(() => {
    // Sin propiedad activa, sin dato todavía, o estado no accionable
    // (`sdk-not-configured` = falta la URL del SDK en el servidor, no lo
    // puede resolver el usuario): no hay aviso.
    if (!alias || (status !== 'not-installed' && status !== 'installed')) {
      toast.dismiss(TOAST_ID);
      return;
    }

    const show = () => {
      // Sin el nombre de la propiedad (pedido explícito del usuario): el aviso
      // es sobre el SDK, no sobre cuál propiedad.
      toast.warning('El SDK no está instalado', {
        id: TOAST_ID,
        closeButton: true,
        action: canInstall
          ? {
              label: 'Instalar',
              onClick: () => router.push('/settings'),
            }
          : undefined,
      });
    };

    if (status === 'not-installed') {
      show();
      // El rechequeo cada 5 min lo maneja el `refetchInterval` del hook
      // (condicional: 5 min sin instalar, 1 h instalado) — acá solo se
      // re-muestra el aviso mientras siga sin conectar.
      const timer = setInterval(show, NOT_INSTALLED_INTERVAL);
      return () => {
        clearInterval(timer);
        toast.dismiss(TOAST_ID);
      };
    }

    // Instalado: sin aviso. El rechequeo cada 1 h lo maneja el mismo
    // `refetchInterval` del hook — no se duplica acá.
    return () => {
      toast.dismiss(TOAST_ID);
    };
  }, [alias, status, canInstall, router]);

  // No renderiza nada: es solo el efecto del aviso.
  return null;
}
