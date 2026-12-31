/** Node más antiguo con lo que usa el servidor (`URL.parse`). */
const MIN_NODE = [22, 1] as const;

/** Qué decir si este Node no alcanza; null si alcanza. */
export function nodeProblem(version: string): string | null {
  const [major = 0, minor = 0] = version.split('.').map(Number);
  if (major > MIN_NODE[0] || (major === MIN_NODE[0] && minor >= MIN_NODE[1])) return null;
  return `GTM Tracking Agent necesita Node ${MIN_NODE.join('.')} o una versión posterior, y aquí hay ${version}. Instala la versión actual desde https://nodejs.org y vuelve a abrir Claude Code.`;
}
