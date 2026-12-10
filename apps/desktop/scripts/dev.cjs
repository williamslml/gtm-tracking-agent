const { spawn, spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const { existsSync, mkdirSync, readFileSync, writeFileSync } = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { localDataDirectory } = require('../src/app-paths.cjs');

const desktopDir = path.resolve(__dirname, '..');
const repoRoot = path.resolve(desktopDir, '../..');
const backendDir = path.join(repoRoot, 'apps', 'backend');
const frontendDir = path.join(repoRoot, 'apps', 'frontend');
const frontendEnvFile = path.join(frontendDir, '.env.local');
// Pasa la carpeta y la base del nombre anterior («Relay») al nuevo antes de arrancar nada.
const dataDir = path.resolve(localDataDirectory(process.env.LOCALAPPDATA ?? path.join(os.homedir(), 'AppData', 'Local')));
const databasePath = path.join(dataDir, 'data.sqlite');
// Cada herramienta se busca desde el paquete que la declara como dependencia.
const migrationBin = path.join(path.dirname(require.resolve('drizzle-kit', { paths: [backendDir] })), 'bin.cjs');
const tsxBin = require.resolve('tsx/cli', { paths: [backendDir] });
const nextBin = require.resolve('next/dist/bin/next', { paths: [frontendDir] });
const children = new Set();
let stopping = false;

/** Lee una variable de un archivo `.env` local sin cargar el resto en este proceso. */
function readEnvFileValue(file, name) {
  if (!existsSync(file)) return undefined;
  const pattern = new RegExp(`^\\s*${name}\\s*=`);
  const line = readFileSync(file, 'utf8').split(/\r?\n/).find((entry) => pattern.test(entry));
  if (!line) return undefined;
  const value = line.slice(line.indexOf('=') + 1).trim();
  return value.replace(/^(?:"([\s\S]*)"|'([\s\S]*)')$/, (_match, doubleQuoted, singleQuoted) => doubleQuoted ?? singleQuoted) || undefined;
}

/**
 * Clave con la que el backend cifra en reposo las credenciales (Stape, claves de IA).
 * Solo para desarrollo: se toma del entorno o de `apps/backend/.env` y, si no existe,
 * se crea una vez y se guarda en la carpeta de datos con permisos solo del usuario.
 * La versión instalable la protegerá con Windows (pendiente en ROADMAP.md).
 */
function ensureCredentialsKey() {
  const configured = process.env.CREDENTIALS_ENCRYPTION_KEY ?? readEnvFileValue(path.join(backendDir, '.env'), 'CREDENTIALS_ENCRYPTION_KEY');
  if (configured) return configured;
  const keyFile = path.join(dataDir, 'dev-credentials.key');
  if (existsSync(keyFile)) {
    const stored = readFileSync(keyFile, 'utf8').trim();
    if (Buffer.from(stored, 'base64').length === 32) return stored;
  }
  const generated = crypto.randomBytes(32).toString('base64');
  writeFileSync(keyFile, generated, { encoding: 'utf8', mode: 0o600 });
  return generated;
}

function log(message) {
  process.stdout.write(`[gtm-agent-desktop] ${message}\n`);
}

function reservePort(preferredPort) {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', (error) => {
      if (preferredPort && error.code === 'EADDRINUSE') {
        reject(new Error(`El puerto ${preferredPort} ya está en uso. Cierra la otra instancia de GTM Tracking Agent o configura GTM_AGENT_DESKTOP_FRONTEND_PORT.`));
        return;
      }
      reject(error);
    });
    server.listen(preferredPort ?? 0, '127.0.0.1', () => {
      const address = server.address();
      server.close((error) => error ? reject(error) : resolve(address.port));
    });
  });
}

function spawnNode(label, entry, args, cwd, env) {
  return spawnCommand(label, process.execPath, [entry, ...args], cwd, env);
}

function spawnCommand(label, command, args, cwd, env, { windowsHide = true, normalExit = false } = {}) {
  const child = spawn(command, args, {
    cwd,
    env,
    stdio: 'inherit',
    windowsHide,
  });
  children.add(child);
  child.once('exit', (code, signal) => {
    children.delete(child);
    if (!stopping) {
      if (normalExit && code === 0 && !signal) {
        log(`${label} se cerró normalmente.`);
        stop(0);
        return;
      }
      log(`${label} terminó inesperadamente (${signal ?? `código ${code ?? 'desconocido'}`}).`);
      void stop(code === 0 ? 1 : code ?? 1);
    }
  });
  child.once('error', (error) => {
    log(`No se pudo iniciar ${label}: ${error.message}`);
    void stop(1);
  });
  return child;
}

function runOneShot(label, entry, args, cwd, env) {
  const result = spawnSync(process.execPath, [entry, ...args], {
    cwd,
    env,
    stdio: 'inherit',
    windowsHide: true,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${label} falló (código ${result.status ?? 'desconocido'}).`);
}

function stop(exitCode = 0) {
  if (stopping) return;
  stopping = true;

  if (process.platform === 'win32') {
    const pids = [...children].map(({ pid }) => pid).filter(Boolean);
    for (const pid of pids) {
      spawnSync('taskkill', ['/pid', String(pid), '/t', '/f'], {
        stdio: 'ignore',
        windowsHide: true,
      });
    }
  } else {
    for (const child of children) child.kill('SIGTERM');
  }

  process.exitCode = exitCode;
}

/** El paquete `electron` exporta la ruta del ejecutable de la plataforma actual. */
function resolveElectron() {
  try {
    const bin = require('electron');
    if (typeof bin === 'string' && existsSync(bin)) return bin;
  } catch {
    // Se informa abajo con el mismo mensaje.
  }
  throw new Error('Falta Electron. Ejecuta npm install en la raíz.');
}

function waitForEndpoint(url, label, timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs;
  const retry = async () => {
    // Si otro proceso ya falló, se deja de esperar para cerrar enseguida.
    while (Date.now() < deadline && !stopping) {
      try {
        const response = await fetch(url, { signal: AbortSignal.timeout(1_500) });
        if (response.ok) return;
      } catch {
        // The local server is still starting.
      }
      await new Promise((resolve) => setTimeout(resolve, 400));
    }
    if (stopping) return;
    throw new Error(`${label} no respondió en ${timeoutMs / 1000} segundos.`);
  };
  return retry();
}

async function main() {
  const electronBin = resolveElectron();
  mkdirSync(dataDir, { recursive: true });

  const backendPort = await reservePort();
  const configuredFrontendPort = Number(process.env.GTM_AGENT_DESKTOP_FRONTEND_PORT ?? 3011);
  if (!Number.isInteger(configuredFrontendPort) || configuredFrontendPort < 1024 || configuredFrontendPort > 65535) {
    throw new Error('GTM_AGENT_DESKTOP_FRONTEND_PORT debe ser un puerto entre 1024 y 65535.');
  }
  const frontendPort = await reservePort(configuredFrontendPort);
  const backendUrl = `http://127.0.0.1:${backendPort}`;
  const frontendUrl = `http://127.0.0.1:${frontendPort}`;
  const baseEnv = {
    ...process.env,
    GTM_AGENT_DATA_DIR: dataDir,
    DATABASE_URL: databasePath,
    HOST: '127.0.0.1',
    PORT: String(backendPort),
    APP_BASE_URL: frontendUrl,
    // El backend local acepta el token que firma el proceso principal y solo escucha en este equipo.
    GTM_AGENT_DESKTOP_AUTH: 'enabled',
    // Un seguimiento con plataforma necesita más de las 8 acciones por turno de la web.
    CHAT_MAX_STEPS: process.env.CHAT_MAX_STEPS ?? '16',
    // Modo de pruebas: GTM y GA4 admiten cualquier cuenta de Google. El instalador no debe definirlo;
    // con `disabled` se prueba la regla de producción.
    GTM_AGENT_GOOGLE_ANY_ACCOUNT: process.env.GTM_AGENT_GOOGLE_ANY_ACCOUNT ?? 'enabled',
    APP_NAME: 'GTM Tracking Agent',
    CREDENTIALS_ENCRYPTION_KEY: ensureCredentialsKey(),
  };

  log(`Datos locales: ${dataDir}`);
  log('Aplicando migraciones de SQLite local…');
  runOneShot('migraciones de SQLite', migrationBin, ['migrate'], backendDir, baseEnv);

  const backendArgs = ['src/server.ts'];
  if (existsSync(path.join(backendDir, '.env'))) backendArgs.unshift('--env-file=.env');
  spawnNode('backend', tsxBin, backendArgs, backendDir, baseEnv);

  const frontendEnv = {
    ...process.env,
    BACKEND_URL: backendUrl,
    NEXT_PUBLIC_APP_NAME: 'GTM Tracking Agent',
    PORT: String(frontendPort),
    NODE_ENV: 'development',
    NEXT_TELEMETRY_DISABLED: '1',
  };
  spawnNode('interfaz', nextBin, ['dev', '--hostname', '127.0.0.1', '--port', String(frontendPort)], frontendDir, frontendEnv);

  await Promise.all([
    waitForEndpoint(`${backendUrl}/api/config/auth-providers`, 'El backend'),
    waitForEndpoint(frontendUrl, 'La interfaz'),
  ]);
  // El backend o la interfaz terminaron mientras se esperaba: no abrir Electron.
  if (stopping) return;

  log('Iniciando GTM Tracking Agent para Windows…');
  // Directorio de cuentas: el de GTM Tracking Agent salvo que se indique otro para pruebas.
  const directoryUrl = process.env.GTM_AGENT_DIRECTORY_URL ?? readEnvFileValue(frontendEnvFile, 'GTM_AGENT_DIRECTORY_URL');
  const electronEnv = {
    ...process.env,
    ...(directoryUrl ? { GTM_AGENT_DIRECTORY_URL: directoryUrl } : {}),
    // Misma carpeta que el backend: ahí queda la clave pública del token local.
    GTM_AGENT_DATA_DIR: dataDir,
    GTM_AGENT_DESKTOP_URL: frontendUrl,
    GTM_AGENT_REPO_ROOT: repoRoot,
    NODE_ENV: 'development',
  };
  spawnCommand('Electron', electronBin, [desktopDir], desktopDir, electronEnv, {
    windowsHide: false,
    normalExit: true,
  });
}

process.once('SIGINT', () => stop(0));
process.once('SIGTERM', () => stop(0));
process.once('uncaughtException', (error) => {
  log(error.stack ?? error.message);
  stop(1);
});
process.once('unhandledRejection', (error) => {
  log(error instanceof Error ? error.stack ?? error.message : String(error));
  stop(1);
});

main().catch((error) => {
  log(error.stack ?? error.message);
  stop(1);
});
