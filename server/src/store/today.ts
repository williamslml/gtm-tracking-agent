/** El día (`AAAA-MM-DD`) en la zona horaria del equipo: en UTC, de noche en América ya sería mañana. */
export function localDay(date: Date | string = new Date()): string {
  const value = new Date(date);
  const two = (part: number) => String(part).padStart(2, '0');
  return `${value.getFullYear()}-${two(value.getMonth() + 1)}-${two(value.getDate())}`;
}
