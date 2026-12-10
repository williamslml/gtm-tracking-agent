'use client';

import { useQuery } from '@tanstack/react-query';
import { requestManualQaLink, type ManualQaLinkRequest } from '../lib/manual-qa-link';

/**
 * Pide el link de QA manual FIRMADO al backend (`POST /api/qa-links`, ver
 * `lib/manual-qa-link.ts`) cuando el diálogo se abre, no cuando el humano hace
 * clic: el clic tiene que poder hacer `window.open` de forma síncrona o el
 * navegador lo bloquea como popup. El link vive 10 minutos, así que pedirlo al
 * abrir el diálogo alcanza de sobra.
 */
export function useManualQaLink(input: ManualQaLinkRequest | null) {
  return useQuery({
    // El link firma también la configuración del evento: dos elementos con el
    // mismo evento y dominio no pueden compartirlo.
    queryKey: ['manual-qa-link', input?.propertyAlias, input?.baseUrl, input?.expectedEvent, JSON.stringify(input?.eventConfig ?? null)],
    queryFn: () => requestManualQaLink(input as ManualQaLinkRequest),
    enabled: input !== null,
    retry: false,
    staleTime: 5 * 60 * 1000,
  });
}
