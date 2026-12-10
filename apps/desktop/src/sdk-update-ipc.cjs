/**
 * Canales de «Actualizar SDK». Igual que los demás canales de espacios: comprueban que llama la
 * ventana de la aplicación, usan la cuenta de la sesión del proceso principal y la interfaz solo
 * elige el espacio por su clave y la versión que la persona vio y confirmó. La dirección de
 * descarga, las llaves y los archivos nunca vienen de la interfaz.
 */
const VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,4}$/;

function registerSdkUpdateIpc({ ipcMain, assertSender, identity, sdkUpdater }) {
  function handle(channel, handler) {
    ipcMain.handle(channel, async (event, input = {}) => {
      assertSender(event);
      if (!input || typeof input !== 'object' || Array.isArray(input) || typeof input.key !== 'string' || input.key.length === 0 || input.key.length > 200) {
        throw new Error('Solicitud inválida.');
      }
      return handler(input);
    });
  }

  handle('sdk-update:status', async (input) => sdkUpdater.status(identity.requireAccount().accountId, input.key));
  handle('sdk-update:apply', async (input) => {
    if (typeof input.version !== 'string' || !VERSION.test(input.version)) throw new Error('Solicitud inválida.');
    const account = identity.requireAccount();
    return sdkUpdater.apply(account.accountId, input.key, { version: input.version, ownerEmail: account.email });
  });
}

module.exports = { registerSdkUpdateIpc };
