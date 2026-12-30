/**
 * Carpeta de datos de la persona: base, credenciales, evidencias y exportaciones.
 * Claude Code entrega `${CLAUDE_PLUGIN_DATA}` en `GTM_AGENT_DATA_DIR` (plugin/.mcp.json).
 * Nunca se usa la carpeta de instalación, que se reemplaza al actualizar.
 */
import { realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';

/**
 * La carpeta de verdad si se llega por un enlace (`.claude` movida a otro disco): Windows puede negarse a
 * crear carpetas a través de él.
 */
function withoutLinks(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    // Todavía no existe: el enlace puede estar más arriba.
    const parent = dirname(path);
    return parent === path ? path : join(withoutLinks(parent), basename(path));
  }
}

export function dataDir(): string {
  const configured = process.env.GTM_AGENT_DATA_DIR?.trim();
  // Un cliente que no sustituye la variable la entrega literal: no es una ruta.
  if (configured && !configured.includes('${')) return withoutLinks(resolve(configured));
  return withoutLinks(join(homedir(), '.gtm-tracking-agent'));
}

export const dataPath = (...parts: string[]): string => join(dataDir(), ...parts);
