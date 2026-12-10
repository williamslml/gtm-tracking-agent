/** Agrega `https://` si falta antes de validar — para que "tusitio.com" no obligue a tipear el protocolo a mano. `null` si ni así resulta una URL válida. */
export function normalizeBaseUrl(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const withProtocol = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    return new URL(withProtocol).toString();
  } catch {
    return null;
  }
}
