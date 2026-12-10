/**
 * Comparación de nombres para `gtm_find_entity_by_name` (ver blueprint
 * sección 13). Sin dependencia externa de fuzzy-matching — la necesidad es
 * chica (comparar contra, como mucho, unos cientos de nombres de un
 * workspace) y no justifica agregar una librería nueva al stack.
 */

export function levenshteinDistance(a: string, b: string): number {
  const rows = a.length + 1;
  const cols = b.length + 1;
  const dp: number[][] = Array.from({ length: rows }, () => new Array<number>(cols).fill(0));

  for (let i = 0; i < rows; i++) dp[i][0] = i;
  for (let j = 0; j < cols; j++) dp[0][j] = j;

  for (let i = 1; i < rows; i++) {
    for (let j = 1; j < cols; j++) {
      dp[i][j] = a[i - 1] === b[j - 1] ? dp[i - 1][j - 1] : 1 + Math.min(dp[i - 1][j], dp[i][j - 1], dp[i - 1][j - 1]);
    }
  }

  return dp[rows - 1][cols - 1];
}

/**
 * "Parecido" = substring en cualquier dirección, o distancia de edición
 * dentro de un umbral relativo al largo del nombre más corto.
 */
export function isSimilarName(a: string, b: string): boolean {
  if (!a || !b) return false;
  if (a === b) return true;
  if (a.includes(b) || b.includes(a)) return true;
  const threshold = Math.max(2, Math.floor(Math.min(a.length, b.length) * 0.25));
  return levenshteinDistance(a, b) <= threshold;
}
