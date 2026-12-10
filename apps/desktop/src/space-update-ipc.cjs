/**
 * Canales de actualización de espacios. Igual que los demás canales de espacios:
 * comprueban que llama la ventana de la aplicación, usan la cuenta de la sesión
 * del proceso principal y la interfaz solo elige el espacio por su clave.
 */
function registerSpaceUpdateIpc({ ipcMain, assertSender, identity, updater }) {
  function handle(channel, handler) {
    ipcMain.handle(channel, async (event, input = {}) => {
      assertSender(event);
      if (!input || typeof input !== 'object' || Array.isArray(input) || typeof input.key !== 'string') throw new Error('Solicitud inválida.');
      return handler(input);
    });
  }

  handle('space-update:check', async (input) => updater.check(identity.requireAccount().accountId, input.key));
  // El correo de la sesión solo se usa para escribir la marca de un espacio anterior a `0007` (su hash, nunca en claro).
  handle('space-update:apply', async (input) => {
    const account = identity.requireAccount();
    return updater.update(account.accountId, input.key, { ownerEmail: account.email });
  });
  handle('space-update:rollback', async (input) => updater.rollback(identity.requireAccount().accountId, input.key));
  handle('space-update:set-auto', async (input) => updater.setAuto(identity.requireAccount().accountId, input.key, input.auto));
}

module.exports = { registerSpaceUpdateIpc };
