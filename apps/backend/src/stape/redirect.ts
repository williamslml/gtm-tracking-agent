/** Ruta del backend local a la que Stape devuelve a la persona tras autorizar. */
export const STAPE_CALLBACK_PATH = '/api/google/callback';

export function stapeRedirectUrl(): string {
  return `http://127.0.0.1:${Number(process.env.PORT ?? 3000)}${STAPE_CALLBACK_PATH}`;
}
