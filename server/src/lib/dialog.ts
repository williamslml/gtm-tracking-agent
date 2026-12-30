/**
 * Texto ajeno dentro de un diálogo: un nombre de GTM no puede agregar líneas ni
 * esconder el resto de la pregunta.
 */
const HIDDEN = /[\p{Cc}\p{Cf}\u2028\u2029]+/gu;

export function dialogText(text: string, max = 60): string {
  const clean = text.replace(HIDDEN, ' ').trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

export function nameList(names: readonly string[], max = 5): string {
  const shown = names
    .slice(0, max)
    .map((name) => dialogText(name))
    .join(', ');
  return names.length > max ? `${shown} y ${names.length - max} más` : shown;
}
