'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { resetScopedData } from '../lib/session-data';
import { useCallback, useEffect, useSyncExternalStore } from 'react';
import { registerQaSigningKey } from '../lib/qa-signing-key';
import { useDesktopIdentity } from './use-desktop-identity';
import { getSpace, listSpaces, type SpaceReference } from '../lib/space-client';

const changeEvent = 'space-selection-changed';
const selectionKey = (uid: string) => `active-space.${uid}`;
function subscribe(callback: () => void) {
  window.addEventListener(changeEvent, callback);
  window.addEventListener('storage', callback);
  return () => { window.removeEventListener(changeEvent, callback); window.removeEventListener('storage', callback); };
}

export function useDesktopSpaces() {
  const { account } = useDesktopIdentity();
  const uid = account?.id;
  const activeKey = useSyncExternalStore(subscribe, () => uid ? localStorage.getItem(selectionKey(uid)) ?? '' : '', () => '');
  const query = useQuery({ queryKey: ['desktop-spaces', uid], queryFn: listSpaces, enabled: !!uid, staleTime: Infinity, refetchOnWindowFocus: false, refetchOnReconnect: false });
  const spaces = query.data ?? [];
  const selected = spaces.find((space) => space.key === activeKey) ?? null;
  const { refetch } = query;
  const queryClient = useQueryClient();
  const selectedKey = selected?.key ?? null;

  // Clave de firma de los enlaces de QA de este equipo en el espacio elegido (lib/qa-signing-key.ts). Un fallo no
  // afecta a la app: el enlace solo no verificará hasta que se registre.
  useEffect(() => {
    if (selectedKey) void registerQaSigningKey(selectedKey);
  }, [selectedKey]);

  const select = useCallback(async (space: SpaceReference) => {
    if (!uid) throw new Error('Inicia sesión para elegir un espacio.');
    try {
      await getSpace(space);
    } finally {
      // La consulta puede cambiar el nombre o el rol, o quitar un espacio sin acceso.
      await refetch();
    }
    const changed = localStorage.getItem(selectionKey(uid)) !== space.key;
    localStorage.setItem(selectionKey(uid), space.key);
    window.dispatchEvent(new Event(changeEvent));
    // Otro espacio: lo consultado del anterior no se muestra mientras carga.
    if (changed) await resetScopedData(queryClient);
  }, [uid, refetch, queryClient]);

  const clear = useCallback(() => {
    if (!uid) return;
    localStorage.removeItem(selectionKey(uid));
    window.dispatchEvent(new Event(changeEvent));
  }, [uid]);

  return { spaces, selected, select, clear, reload: refetch, isLoading: query.isLoading, isError: query.isError };
}
