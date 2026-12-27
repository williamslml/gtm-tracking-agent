/**
 * Carpeta de datos de la persona: base, credenciales, evidencias y exportaciones.
 * Claude Code entrega `${CLAUDE_PLUGIN_DATA}` en `GTM_AGENT_DATA_DIR` (plugin/.mcp.json).
 * Nunca se usa la carpeta de instalación, que se reemplaza al actualizar.
 */
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

export function dataDir(): string {
  const configured = process.env.GTM_AGENT_DATA_DIR?.trim();
  // Un cliente que no sustituye la variable la entrega literal: no es una ruta.
  if (configured && !configured.includes('${')) return resolve(configured);
  return join(homedir(), '.gtm-tracking-agent');
}

export const dataPath = (...parts: string[]): string => join(dataDir(), ...parts);
