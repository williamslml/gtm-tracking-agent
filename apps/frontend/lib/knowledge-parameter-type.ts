import type { ParameterType } from '../hooks/use-knowledge';

/**
 * Nunca tipos de programación (string/number/boolean) — el usuario final no
 * es developer, esto describe cómo lo espera la plataforma de tracking
 * (GA4/GTM), no el tipo de JS. Duplicado a propósito en
 * `apps/backend/src/ai/chat.ts` — son 5 entradas, no amerita un paquete
 * compartido entre frontend/backend por esto.
 */
export const PARAMETER_TYPE_LABEL: Record<ParameterType, string> = {
  text: 'Texto',
  number: 'Número',
  currency: 'Moneda',
  date: 'Fecha',
  product_list: 'Lista de productos',
};

export const PARAMETER_TYPE_OPTIONS: ParameterType[] = ['text', 'number', 'currency', 'date', 'product_list'];
