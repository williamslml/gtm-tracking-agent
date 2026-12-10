const { contextBridge, ipcRenderer } = require('electron');

const VERSION_ARGUMENT = '--app-version=';
const version = process.argv.find((argument) => argument.startsWith(VERSION_ARGUMENT))?.slice(VERSION_ARGUMENT.length) ?? '';

contextBridge.exposeInMainWorld('desktopBridge', Object.freeze({
  isDesktop: true,
  version,
  setTitleBarTheme: (theme) => ipcRenderer.send('window:set-titlebar-theme', theme),
  getPendingInvitation: () => ipcRenderer.invoke('invitation:read'),
  clearPendingInvitation: (invitation) => ipcRenderer.invoke('invitation:clear', invitation),
  onInvitationReceived: (callback) => {
    const listener = () => callback();
    ipcRenderer.on('invitation:received', listener);
    return () => ipcRenderer.removeListener('invitation:received', listener);
  },
  // Cuenta de la persona: la sesión y sus claves viven en el proceso principal.
  identity: Object.freeze({
    session: () => ipcRenderer.invoke('identity:session'),
    signIn: (input) => ipcRenderer.invoke('identity:sign-in', input),
    signUp: (input) => ipcRenderer.invoke('identity:sign-up', input),
    unlock: (input) => ipcRenderer.invoke('identity:unlock', input),
    setProfile: (input) => ipcRenderer.invoke('identity:set-profile', input),
    acceptInvitation: (input) => ipcRenderer.invoke('identity:accept-invitation', input),
    resetPassword: (input) => ipcRenderer.invoke('identity:reset-password', input),
    // Avisos de la cuenta y espacios que siguen con la contraseña anterior.
    notices: () => ipcRenderer.invoke('identity:notices'),
    dismissNotices: () => ipcRenderer.invoke('identity:dismiss-notices'),
    updateOldPassword: (input) => ipcRenderer.invoke('identity:update-old-password', input),
    signOut: () => ipcRenderer.invoke('identity:sign-out'),
    token: () => ipcRenderer.invoke('identity:token'),
    // Atestación de un espacio de esta cuenta, para asociarlo a una propiedad (el origen lo resuelve el proceso principal).
    spaceAttestation: (input) => ipcRenderer.invoke('identity:space-attestation', input),
  }),
  // Historial de chat privado: se cifra en el proceso principal antes de salir del equipo.
  chats: Object.freeze({
    status: () => ipcRenderer.invoke('chats:status'),
    pull: (input) => ipcRenderer.invoke('chats:pull', input),
    push: (conversation) => ipcRenderer.invoke('chats:push', conversation),
    remove: (input) => ipcRenderer.invoke('chats:remove', input),
  }),
  cloudflareStatus: (input) => ipcRenderer.invoke('cloudflare:status', input),
  connectCloudflare: (input) => ipcRenderer.invoke('cloudflare:connect', input),
  listSpaces: (input) => ipcRenderer.invoke('space:list', input),
  createSpace: (input) => ipcRenderer.invoke('space:create', input),
  joinSpace: (input) => ipcRenderer.invoke('space:join', input),
  leaveSpace: (input) => ipcRenderer.invoke('space:leave', input),
  forgetSpace: (input) => ipcRenderer.invoke('space:forget', input),
  runSpaceOperation: (input) => ipcRenderer.invoke('space:run', input),
  // Clave de firma de los enlaces de QA de este equipo: la lee y la registra el proceso principal.
  registerQaKey: (input) => ipcRenderer.invoke('space:register-qa-key', input),
  // Detectar espacios en la cuenta de Cloudflare antes de crear, retomar, entrar y eliminar una creación a medias.
  spaceLifecycle: Object.freeze({
    detect: (input) => ipcRenderer.invoke('space-lifecycle:detect', input),
    connect: (input) => ipcRenderer.invoke('space-lifecycle:connect', input),
    resume: (input) => ipcRenderer.invoke('space-lifecycle:resume', input),
    remove: (input) => ipcRenderer.invoke('space-lifecycle:delete', input),
  }),
  // Versión del servicio de cada espacio y su actualización (solo quien organiza la aplica).
  spaceUpdate: Object.freeze({
    check: (input) => ipcRenderer.invoke('space-update:check', input),
    apply: (input) => ipcRenderer.invoke('space-update:apply', input),
    setAuto: (input) => ipcRenderer.invoke('space-update:set-auto', input),
    rollback: (input) => ipcRenderer.invoke('space-update:rollback', input),
  }),
  // «Actualizar SDK»: la dirección de descarga, las llaves y los archivos los resuelve el proceso principal.
  sdkUpdate: Object.freeze({
    status: (input) => ipcRenderer.invoke('sdk-update:status', input),
    apply: (input) => ipcRenderer.invoke('sdk-update:apply', input),
  }),
}));
