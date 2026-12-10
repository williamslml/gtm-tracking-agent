/**
 * Escritorio: no hay cuentas de servicio. Todo acceso a Tag Manager usa la
 * conexión de Stape de quien tiene la sesión en este equipo, también en los
 * trabajos en segundo plano y en el proceso hijo del MCP, que no ven la sesión.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { AppError } from '../lib/errors.js';

export function usesStape(): boolean {
  return process.env.GTM_AGENT_DESKTOP_AUTH === 'enabled';
}

let remembered: string | null = null;

function userFile(): string | null {
  return process.env.GTM_AGENT_DATA_DIR ? path.join(process.env.GTM_AGENT_DATA_DIR, 'stape', 'desktop-user') : null;
}

function readSaved(): string | null {
  const file = userFile();
  if (!file) return null;
  try {
    return readFileSync(file, 'utf8').trim() || null;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

/** Se guarda en disco para que los otros procesos y el próximo arranque lo conozcan. */
export function rememberDesktopUser(userId: string): void {
  remembered = userId;
  const file = userFile();
  if (!file || readSaved() === userId) return;
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, userId, { encoding: 'utf8', mode: 0o600 });
}

export function desktopUserId(): string {
  const userId = readSaved() ?? remembered;
  if (!userId) throw new AppError('GTM_PERMISSION_DENIED', 'Inicia sesión en la aplicación para trabajar con GTM.');
  return userId;
}
