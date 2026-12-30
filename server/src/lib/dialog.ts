/**
 * Texto ajeno dentro de un diálogo: un nombre de GTM no puede agregar líneas ni
 * esconder el resto de la pregunta.
 */
// Incluye los que se ven como un espacio sin serlo: rellenos del coreano, braille vacío y selectores de variación.
const HIDDEN = /[\p{Cc}\p{Cf}\p{DI}\s\u2800]+/gu;

export function dialogText(text: string, max = 60): string {
  const clean = text.replace(HIDDEN, ' ').trim();
  const characters = [...clean];
  return characters.length > max ? `${characters.slice(0, max - 1).join('')}…` : clean;
}

/** Un nombre con comas parecería varios: va entre comillas. */
const listed = (name: string) => (/[,«»]| y \d+ más/.test(name) ? `«${name.replace(/[«»]/g, '"')}»` : name);

export function nameList(names: readonly string[], max = 5): string {
  const shown = names
    .slice(0, max)
    .map((name) => listed(dialogText(name)))
    .join(', ');
  return names.length > max ? `${shown} y ${names.length - max} más` : shown;
}
