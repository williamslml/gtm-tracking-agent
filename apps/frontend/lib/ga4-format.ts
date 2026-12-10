/** `dateHour` de GA4 (`YYYYMMDDHH`, ver `hooks/use-ga4-monitoring.ts`) → fecha/hora legible, en el locale real del navegador (nunca un país hardcodeado — mismo criterio que `catalog-format.ts`). */
export function formatDateHour(dateHour: string): string {
  const year = Number(dateHour.slice(0, 4));
  const month = Number(dateHour.slice(4, 6)) - 1;
  const day = Number(dateHour.slice(6, 8));
  const hour = Number(dateHour.slice(8, 10));
  const date = new Date(year, month, day, hour);
  return date.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

/**
 * Eje X del gráfico de tendencia: solo la hora (`HH:00`) cuando el rango cabe
 * en un día. Con más de un día se agrega la fecha, porque la misma hora se
 * repetía y no se sabía de qué día era cada punto.
 */
export function formatHourOnly(dateHour: string, withDay = false): string {
  const hour = dateHour.slice(8, 10);
  if (!withDay) return `${hour}:00`;
  const date = new Date(Number(dateHour.slice(0, 4)), Number(dateHour.slice(4, 6)) - 1, Number(dateHour.slice(6, 8)));
  return `${date.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })} ${hour}:00`;
}
