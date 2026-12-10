const { app, BrowserWindow, ipcMain, safeStorage, session, shell } = require('electron');
const { appendFileSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } = require('node:fs');
const { randomBytes } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const path = require('node:path');
const { createSpaceProofKeys } = require('./space-proof-keys.cjs');
const { createSpaceClient } = require('./space-client.cjs');
const { createSpaceDirectory } = require('./space-directory.cjs');
const { createSpaceService } = require('./space-service.cjs');
const { createCloudflareSession } = require('./cloudflare-session.cjs');
const { registerSpaceIpc } = require('./space-ipc.cjs');
const { APP_PROTOCOL, LEGACY_APP_PROTOCOL, isAppLink } = require('./space-url.cjs');
const { localAppDataRoot, localDataDirectory, resolveAppFolder } = require('./app-paths.cjs');
const { createIdentityStore } = require('./identity-store.cjs');
const { createIdentityService } = require('./identity-service.cjs');
const { createAccountDirectory } = require('./account-directory.cjs');
const { registerIdentityIpc } = require('./identity-ipc.cjs');
const { createChatKeyStore } = require('./chat-key-store.cjs');
const { createChatSync } = require('./chat-sync.cjs');
const { registerChatIpc } = require('./chat-ipc.cjs');
const { createSpaceUpdater, createWranglerRunner } = require('./space-update.cjs');
const { createSpaceLifecycle } = require('./space-lifecycle.cjs');
const { registerSpaceLifecycleIpc } = require('./space-lifecycle-ipc.cjs');
const { createSpaceProbe } = require('./space-discovery.cjs');
const { registerSpaceUpdateIpc } = require('./space-update-ipc.cjs');
const { createSdkReleaseCache, createSdkUpdater } = require('./sdk-update.cjs');
const { loadReleaseKeys } = require('./sdk-release.cjs');
const { registerSdkUpdateIpc } = require('./sdk-update-ipc.cjs');
const { createQaKeyRegistration } = require('./qa-key-registration.cjs');

const DEV_URL = process.env.GTM_AGENT_DESKTOP_URL ?? 'http://127.0.0.1:3011';
const DEV_ORIGIN = new URL(DEV_URL).origin;
const LIFECYCLE_LOG_LIMIT = 1024 * 1024;
/** Misma carpeta que usa el backend local (`GTM_AGENT_DATA_DIR`): ahí vive la clave pública del token. */
// Antes de que Electron abra nada: la carpeta de Roaming (sesión del navegador y la llave de safeStorage)
// pasa del nombre anterior al nuevo, o se sigue usando la anterior si no se puede mover.
app.setPath('userData', resolveAppFolder(app.getPath('appData')));
const appDataDirectory = () => localDataDirectory();
function logLifecycle(event, detail = '') {
  const line = `${new Date().toISOString()} ${event}${detail ? ` ${detail}` : ''}\n`;
  try {
    const dir = appDataDirectory();
    mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'desktop-lifecycle.log');
    // Conserva solo el registro actual y el anterior para que no crezca sin límite.
    try { if (statSync(file).size > LIFECYCLE_LOG_LIMIT) renameSync(file, `${file}.1`); } catch { /* Aún no existe. */ }
    appendFileSync(file, line, 'utf8');
  } catch {
    // El registro de diagnóstico no debe impedir que GTM Tracking Agent abra.
  }
  console.log(`[gtm-agent-desktop] ${event}${detail ? ` ${detail}` : ''}`);
}
// Último enlace de la aplicación recibido: invitación (`gtm-tracking-agent://invite`) o
// restablecimiento de contraseña (`gtm-tracking-agent://reset`). Los de `relay-app://` también se abren.
let pendingInvitation = null;

function invitationFile() { return path.join(app.getPath('userData'), 'pending-invitation.bin'); }
function savePendingInvitation() {
  if (!app.isReady() || !pendingInvitation) return;
  try {
    if (!safeStorage.isEncryptionAvailable()) return;
    const target = invitationFile();
    mkdirSync(path.dirname(target), { recursive: true });
    const temporary = `${target}.${randomBytes(8).toString('hex')}.tmp`;
    try {
      writeFileSync(temporary, safeStorage.encryptString(pendingInvitation), { mode: 0o600 });
      renameSync(temporary, target);
    } finally {
      try { unlinkSync(temporary); } catch { /* El archivo temporal ya fue movido. */ }
    }
  } catch { logLifecycle('invitation-persist-failed'); }
}

function restorePendingInvitation() {
  if (pendingInvitation) { savePendingInvitation(); return; }
  try {
    if (!safeStorage.isEncryptionAvailable()) return;
    const encrypted = readFileSync(invitationFile());
    if (encrypted.length > 8192) return;
    acceptInvitationLink(safeStorage.decryptString(encrypted));
  } catch { /* Puede no existir una invitación guardada. */ }
}

function clearPendingInvitation(value) {
  if (pendingInvitation !== value) return;
  pendingInvitation = null;
  try { unlinkSync(invitationFile()); } catch (error) { if (error.code !== 'ENOENT') logLifecycle('invitation-clear-failed'); }
}

function acceptInvitationLink(value) {
  if (!isAppLink(value)) return false;
  pendingInvitation = value;
  savePendingInvitation();
  const [win] = BrowserWindow.getAllWindows();
  if (win && !win.isDestroyed() && isLocalAppUrl(win.webContents.getURL())) win.webContents.send('invitation:received');
  return true;
}

for (const argument of process.argv.slice(1)) acceptInvitationLink(argument);
app.on('open-url', (event, url) => { if (acceptInvitationLink(url)) event.preventDefault(); });
const EXTERNAL_HOSTS = new Set([
  'accounts.google.com',
  // «Continuar con ChatGPT» (apps/backend/src/ai/chatgpt.ts).
  'auth.openai.com',
  'developers.openai.com',
  'analytics.google.com',
  'tagmanager.google.com',
  'github.com',
  // Autorización de Google mediante Stape (apps/backend/src/stape).
  'gtm-mcp.stape.io',
  'mcp-google-analytics.stape.io',
]);

function isAllowedExternalUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && EXTERNAL_HOSTS.has(url.hostname);
  } catch {
    return false;
  }
}

function isLocalAppUrl(value) {
  try {
    const url = new URL(value);
    return url.origin === DEV_ORIGIN && url.hostname === '127.0.0.1';
  } catch {
    return false;
  }
}

/** Solo el marco principal de la interfaz local puede hablar con el proceso principal. */
function isTrustedSender(event) {
  return isLocalAppUrl(event.senderFrame?.url ?? '') && event.senderFrame === event.sender.mainFrame;
}

// Todo contenido web queda aislado y sin salida: nada de webviews, ventanas
// nuevas ni navegación fuera de la interfaz local; los enlaces permitidos se
// abren en el navegador del sistema.
app.enableSandbox();
app.on('web-contents-created', (_event, contents) => {
  contents.on('will-attach-webview', (event) => event.preventDefault());
  contents.setWindowOpenHandler(({ url }) => {
    if (isAllowedExternalUrl(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  contents.on('will-navigate', (event, url) => {
    if (!isLocalAppUrl(url)) event.preventDefault();
  });
  contents.on('will-redirect', (event, url, _isInPlace, isMainFrame) => {
    if ((event.isMainFrame ?? isMainFrame) && !isLocalAppUrl(event.url ?? url)) event.preventDefault();
  });
});

async function waitForFrontend() {
  const deadline = Date.now() + 60_000;
  let lastError;

  while (Date.now() < deadline) {
    try {
      const response = await fetch(DEV_URL, { signal: AbortSignal.timeout(2_000) });
      if (response.ok) return;
      lastError = new Error(`Frontend respondió HTTP ${response.status}`);
    } catch (error) {
      lastError = error;
    }

    await delay(500);
  }

  throw new Error(`La aplicación no pudo iniciar la interfaz local: ${lastError?.message ?? 'tiempo agotado'}`);
}

async function createWindow() {
  const win = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 1024,
    minHeight: 680,
    show: false,
    backgroundColor: '#101114',
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#10111400', symbolColor: '#f4f4f5', height: 38 },
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      // La versión sale del paquete de la app, también cuando está empaquetada.
      additionalArguments: [`--app-version=${app.getVersion()}`],
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
    },
  });
  win.removeMenu();
  win.on('close', () => logLifecycle('window-close'));
  win.on('closed', () => logLifecycle('window-closed'));
  win.webContents.on('render-process-gone', (_event, details) => {
    logLifecycle('renderer-gone', `reason=${details.reason} exitCode=${details.exitCode}`);
  });
  win.webContents.on('unresponsive', () => logLifecycle('renderer-unresponsive'));
  win.webContents.on('responsive', () => logLifecycle('renderer-responsive'));

  await waitForFrontend();
  console.log(`[gtm-agent-desktop] Frontend listo: ${DEV_URL}`);
  await win.loadURL(DEV_URL);
  console.log('[gtm-agent-desktop] Interfaz cargada en Electron.');
  win.show();
  console.log('[gtm-agent-desktop] Ventana de GTM Tracking Agent visible.');
}

const hasSingleInstanceLock = app.requestSingleInstanceLock();
logLifecycle('app-start', `singleInstanceLock=${hasSingleInstanceLock}`);
if (!hasSingleInstanceLock) app.quit();

app.on('child-process-gone', (_event, details) => {
  logLifecycle('child-process-gone', `type=${details.type} reason=${details.reason} exitCode=${details.exitCode}`);
});
app.on('before-quit', () => logLifecycle('before-quit'));
app.on('will-quit', () => logLifecycle('will-quit'));
app.on('quit', (_event, exitCode) => logLifecycle('app-quit', `exitCode=${exitCode}`));

app.on('second-instance', (_event, commandLine) => {
  for (const argument of commandLine) acceptInvitationLink(argument);
  const [win] = BrowserWindow.getAllWindows();
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.focus();
});

app.whenReady().then(async () => {
  // La segunda instancia solo entrega su enlace a la primera y se cierra.
  if (!hasSingleInstanceLock) return;
  restorePendingInvitation();
  if (app.isPackaged) {
    app.setAsDefaultProtocolClient(APP_PROTOCOL);
    app.setAsDefaultProtocolClient(LEGACY_APP_PROTOCOL);
  }
  // Solo se concede copiar al portapapeles desde la propia interfaz; el resto se niega.
  session.defaultSession.setPermissionRequestHandler((contents, permission, callback, details) => {
    callback(permission === 'clipboard-sanitized-write' && isLocalAppUrl(details?.requestingUrl ?? contents.getURL()));
  });
  const assertSender = (event) => {
    if (!isTrustedSender(event)) throw new Error('No se pudo acceder al espacio.');
  };
  const dataDirectory = app.getPath('userData');
  const repoRoot = process.env.GTM_AGENT_REPO_ROOT;
  const proofKeys = createSpaceProofKeys({ dataDirectory, safeStorage });
  const directory = createSpaceDirectory({ dataDirectory });
  const client = createSpaceClient({ proofKeys });
  const spacesRoot = path.join(resolveAppFolder(localAppDataRoot()), 'spaces');
  // Wrangler corre con esta carpeta como directorio de trabajo: si no existe, no arranca.
  mkdirSync(spacesRoot, { recursive: true });
  // Actualización del Worker y D1 de cada espacio (space-update.cjs). Su `gate`
  // bloquea las operaciones de un espacio que exige actualizar.
  // Último lanzamiento firmado del SDK aprobado en este equipo; el actualizador de espacios lo usa para no bajar un espacio de versión.
  const sdkCache = createSdkReleaseCache({ dataDirectory, keys: () => loadReleaseKeys() });
  const updater = createSpaceUpdater({
    repoRoot, spacesRoot, dataDirectory, client, directory,
    sdkSource: { loadCached: () => sdkCache.load() },
    // Tras publicar, `GET /gtm-agent-space` tiene que responder con la versión nueva.
    healthCheck: async (workerUrl, workerVersion) => (await createSpaceProbe()(workerUrl))?.workerVersion === workerVersion,
  });
  const service = createSpaceService({ proofKeys, directory, client, compatibility: updater.gate });
  // Historial de chat privado, cifrado de punta a punta (se enlaza con la cuenta abajo).
  let identity = null;
  const chats = createChatSync({
    currentAccountId: () => {
      const account = identity?.session().account;
      return account ? identity.requireAccount().accountId : null;
    },
    wrapKey: () => identity?.chatWrapKey() ?? null,
    localSpaces: directory,
    client,
    keyStore: createChatKeyStore({ dataDirectory, safeStorage }),
  });
  identity = createIdentityService({
    store: createIdentityStore({ dataDirectory: appDataDirectory(), safeStorage }),
    accounts: createAccountDirectory(),
    spaces: service,
    localSpaces: directory,
    chatKeys: chats.hooks,
  });
  // Una sesión que no se debía mantener se cierra antes de mostrar la ventana.
  await identity.endTemporarySession().catch(() => logLifecycle('temporary-session-cleanup-failed'));
  registerIdentityIpc({ ipcMain, assertSender, identity });
  registerChatIpc({ ipcMain, assertSender, chats });
  const cloudflare = createCloudflareSession({ repoRoot });
  const lifecycle = createSpaceLifecycle({
    repoRoot, spacesRoot, runWrangler: createWranglerRunner({ repoRoot }), identity, accounts: createAccountDirectory(),
    service, directory, proofKeys, client, cloudflare,
  });
  const qaKeys = createQaKeyRegistration({ dataDirectory: appDataDirectory(), client, directory });
  registerSpaceIpc({ ipcMain, assertSender, identity, service, cloudflare, lifecycle, qaKeys });
  // Detectar, retomar, entrar y eliminar espacios en la cuenta de Cloudflare (space-lifecycle.cjs).
  registerSpaceLifecycleIpc({ ipcMain, assertSender, lifecycle });
  registerSpaceUpdateIpc({ ipcMain, assertSender, identity, updater });
  registerSdkUpdateIpc({
    ipcMain, assertSender, identity,
    sdkUpdater: createSdkUpdater({ updater, cache: sdkCache, repoRoot, appVersion: app.getVersion() }),
  });

  ipcMain.handle('invitation:read', (event) => {
    if (!isTrustedSender(event)) return null;
    return pendingInvitation;
  });
  ipcMain.handle('invitation:clear', (event, invitation) => {
    if (isTrustedSender(event) && typeof invitation === 'string') clearPendingInvitation(invitation);
  });

  ipcMain.on('window:set-titlebar-theme', (event, theme) => {
    if (!isTrustedSender(event) || (theme !== 'dark' && theme !== 'light')) return;
    const window = BrowserWindow.fromWebContents(event.sender);
    if (!window || window.isDestroyed()) return;
    const color = theme === 'dark' ? '#101114' : '#faf7f2';
    window.setBackgroundColor(color);
    window.setTitleBarOverlay({
      color: `${color}00`,
      symbolColor: theme === 'dark' ? '#f4f4f5' : '#29251f',
      height: 38,
    });
  });

  try {
    await createWindow();
  } catch (error) {
    logLifecycle('startup-failed');
    console.error(error);
    app.exit(1);
  }

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) void createWindow();
  });
});

app.on('window-all-closed', () => {
  logLifecycle('window-all-closed');
  if (process.platform !== 'darwin') app.quit();
});
