/**
 * Canales de espacios y Cloudflare. Cada uno comprueba que llama la ventana de
 * la aplicación y usa la cuenta de la sesión del proceso principal: la interfaz
 * no envía identidad. Los espacios nunca reciben la contraseña ni la clave maestra.
 */
function registerSpaceIpc({ ipcMain, assertSender, identity, service, cloudflare, lifecycle, qaKeys }) {
  let cloudflareLogin = false;

  function handle(channel, handler) {
    ipcMain.handle(channel, async (event, input = {}) => {
      assertSender(event);
      if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Solicitud inválida.');
      return handler(input);
    });
  }

  handle('space:list', async () => service.list(identity.requireAccount().accountId));
  handle('space:run', async (input) => service.run(identity.requireAccount().accountId, input.key, input.operation, input.params));
  handle('space:join', async (input) => identity.joinWithSession({ invitationLink: input.invitationLink, displayName: input.displayName }));
  // También se quita del directorio de cuentas.
  handle('space:leave', async (input) => identity.leaveSpace({ key: input.key }));
  handle('space:forget', async (input) => { service.forget(identity.requireAccount().accountId, input.key); });
  // Clave pública de QA de este equipo (la lee el proceso principal de la carpeta de datos, no la manda la interfaz).
  handle('space:register-qa-key', async (input) => qaKeys.register(identity.requireAccount().accountId, input.key));

  // Crear, retomar, entrar a un espacio existente y eliminar una creación a medias viven en `space-lifecycle.cjs`.
  handle('space:create', async (input) => lifecycle.create(input));

  handle('cloudflare:status', async () => {
    identity.requireAccount();
    return cloudflare.status();
  });
  handle('cloudflare:connect', async (input) => {
    if (cloudflareLogin) throw new Error('Ya hay una conexión con Cloudflare en curso.');
    cloudflareLogin = true;
    try {
      identity.requireAccount();
      return await cloudflare.login({ switchAccount: input.switchAccount === true });
    } finally {
      cloudflareLogin = false;
    }
  });
}

module.exports = { registerSpaceIpc };
