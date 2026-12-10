'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../lib/api-client';

export interface GoogleAccountLink {
  connected: boolean;
  accountId?: string;
  email?: string | null;
}

/**
 * Qué cuenta de Google está conectada para LOGIN — ya no comparte nada con
 * GTM (ver ARCHITECTURE.md 13.7: el permiso de administrar usuarios de GTM
 * ahora vive en la conexión de la organización,
 * use-organization-google-connection.ts). "Conecté por casualidad la cuenta
 * equivocada, no puedo desvincularme y conectar otra" (pedido explícito). El
 * email viene decodificado del `id_token` guardado
 * (`GET /api/auth-extra/google-account`), no de una llamada en vivo a
 * Google.
 */
export function useGoogleAccountLink() {
  return useQuery({
    queryKey: ['google-account-link'],
    queryFn: () => api.get<GoogleAccountLink>('/auth-extra/google-account'),
  });
}

/**
 * Desvincula la cuenta de Google — vía `POST /api/auth-extra/google-account/unlink`
 * (src/auth/google-account-routes.ts), NUNCA `authClient.unlinkAccount`
 * directo: esa ruta revoca de verdad el acceso en GTM de toda propiedad que
 * dependía de esta cuenta (`grantedViaAccountId`) y las desconecta ANTES de
 * borrar la fila `account` — sin eso, better-auth chocaría contra la foreign
 * key de `gtm_properties.grantedViaAccountId` al borrarla. IMPORTANTE para
 * quien la usa: esto NO fuerza a Google a mostrar el selector de cuentas —
 * si el navegador sigue con esa cuenta de Google logueada, conectar de nuevo
 * va a volver a elegirla sola. Hace falta cerrar sesión de esa cuenta en el
 * navegador (o usar una ventana privada) antes de volver a conectar.
 */
export function useUnlinkGoogleAccount() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (accountId: string) => api.post('/auth-extra/google-account/unlink', { accountId }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['google-account-link'] });
      queryClient.invalidateQueries({ queryKey: ['properties'] });
      queryClient.invalidateQueries({ queryKey: ['disconnected-properties'] });
      // La conexión de la organización puede ser esta misma cuenta.
      queryClient.invalidateQueries({ queryKey: ['organization-google-connection'] });
    },
  });
}
