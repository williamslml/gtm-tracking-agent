'use client';

import { useEffect, useRef, useState } from 'react';
import { authClient } from '../lib/auth-client';

export type UsernameAvailabilityStatus = 'idle' | 'checking' | 'available' | 'taken' | 'invalid';

const MIN_LENGTH = 3;
// Mismo patrón que el validador default del plugin `username` de better-auth
// (apps/backend/src/auth/auth.ts) — feedback en el frontend tiene que
// coincidir con lo que el backend realmente va a aceptar.
const VALID_PATTERN = /^[a-zA-Z0-9_.]+$/;

/**
 * Validación de nombre de usuario EN TIEMPO REAL, mientras la persona
 * todavía está tipeando — nunca recién al tocar el botón de crear (pedido
 * explícito del usuario). Debounce de 400ms antes de golpear
 * `authClient.isUsernameAvailable` para no mandar un request por tecla.
 */
export function useUsernameAvailability(username: string): { status: UsernameAvailabilityStatus } {
  const [status, setStatus] = useState<UsernameAvailabilityStatus>('idle');
  const requestIdRef = useRef(0);

  useEffect(() => {
    // Cada valor nuevo invalida el chequeo en curso, también si es vacío o
    // inválido: si no, la respuesta de un nombre anterior marcaba "Disponible"
    // con el campo ya vacío y habilitaba crear la cuenta.
    const requestId = ++requestIdRef.current;
    if (!username) {
      setStatus('idle');
      return;
    }
    if (username.length < MIN_LENGTH || !VALID_PATTERN.test(username)) {
      setStatus('invalid');
      return;
    }

    setStatus('checking');
    const timeout = setTimeout(async () => {
      try {
        const { data } = await authClient.isUsernameAvailable({ username });
        // Descarta respuestas de chequeos viejos si la persona ya siguió tipeando.
        if (requestId !== requestIdRef.current) return;
        setStatus(data?.available ? 'available' : 'taken');
      } catch {
        if (requestId !== requestIdRef.current) return;
        setStatus('idle');
      }
    }, 400);

    return () => clearTimeout(timeout);
  }, [username]);

  return { status };
}
