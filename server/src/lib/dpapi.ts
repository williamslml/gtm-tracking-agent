/**
 * DPAPI de Windows: protege un secreto para la cuenta de Windows de la persona.
 * Se usa el PowerShell que trae Windows, sin módulos nativos. El secreto viaja
 * por stdin y stdout del proceso, nunca en la línea de comandos.
 */
import { execFile, type ExecFileException } from 'node:child_process';
import { join } from 'node:path';
import { AppError } from './errors.js';

export interface KeyProtector {
  protect(secret: Buffer): Promise<Buffer>;
  unprotect(payload: Buffer): Promise<Buffer>;
}

const TIMEOUT_MS = 20_000;

/** Windows no llegó a contestar: no dice nada de lo guardado, que sigue sirviendo. */
const didNotRun = (error: ExecFileException) => error.killed === true || typeof error.code === 'string';

async function run(method: 'Protect' | 'Unprotect', input: Buffer): Promise<Buffer> {
  if (process.platform !== 'win32') {
    throw new AppError(
      'CONFIG_ERROR',
      'Las credenciales se protegen con Windows. Este plugin solo se conecta a Google desde Windows.'
    );
  }
  const executable = join(
    process.env.SystemRoot ?? 'C:\\Windows',
    'System32',
    'WindowsPowerShell',
    'v1.0',
    'powershell.exe'
  );
  const script = [
    "$ErrorActionPreference='Stop'",
    'Add-Type -AssemblyName System.Security',
    '$in=[Convert]::FromBase64String([Console]::In.ReadToEnd().Trim())',
    `$out=[Security.Cryptography.ProtectedData]::${method}($in,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)`,
    '[Console]::Out.Write([Convert]::ToBase64String($out))',
  ].join(';');
  return new Promise((resolve, reject) => {
    const child = execFile(
      executable,
      ['-NoProfile', '-NonInteractive', '-Command', script],
      { timeout: TIMEOUT_MS, windowsHide: true, encoding: 'utf8' },
      (error, stdout) => {
        const result = Buffer.from(stdout.trim(), 'base64');
        // El detalle de PowerShell no se propaga: no ayuda a la persona.
        if (error && didNotRun(error)) {
          reject(
            new AppError(
              'CONFIG_ERROR',
              'Windows no respondió al abrir tus credenciales. Siguen guardadas: inténtalo nuevamente en un momento.',
              { retryable: true }
            )
          );
        } else if (error || result.length === 0) {
          reject(
            new AppError(
              'CREDENTIALS_UNREADABLE',
              method === 'Protect'
                ? 'Windows no pudo proteger la clave de tus credenciales. Inténtalo nuevamente.'
                : 'Windows no pudo abrir las credenciales guardadas. Vuelve a conectar tu cuenta de Google.'
            )
          );
        } else resolve(result);
      }
    );
    child.stdin?.on('error', () => undefined);
    child.stdin?.end(input.toString('base64'));
  });
}

export const windowsProtector: KeyProtector = {
  protect: (secret) => run('Protect', secret),
  unprotect: (payload) => run('Unprotect', payload),
};
