/**
 * Canales del ciclo de vida de espacios (`space-lifecycle.cjs`). Como los demás canales
 * de espacios: comprueban que llama la ventana de la aplicación, usan la cuenta de la
 * sesión del proceso principal y validan cada campo antes de actuar. La interfaz solo
 * elige el espacio por el nombre del recurso que recibió de la detección; qué Worker y
 * qué base se tocan se vuelve a comprobar en el proceso principal.
 */
function registerSpaceLifecycleIpc({ ipcMain, assertSender, lifecycle }) {
  function handle(channel, handler) {
    ipcMain.handle(channel, async (event, input = {}) => {
      assertSender(event);
      if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Solicitud inválida.');
      return handler(input);
    });
  }

  handle('space-lifecycle:detect', (input) => lifecycle.detect({ accountId: input.accountId }));
  handle('space-lifecycle:connect', (input) => lifecycle.connectExisting({ accountId: input.accountId, resourceName: input.resourceName }));
  handle('space-lifecycle:resume', (input) => lifecycle.create({
    accountId: input.accountId, resourceName: input.resourceName, name: typeof input.name === 'string' ? input.name : '',
    ...(typeof input.displayName === 'string' ? { displayName: input.displayName } : {}),
  }));
  handle('space-lifecycle:delete', (input) => lifecycle.deleteIncomplete({
    accountId: input.accountId, resourceName: input.resourceName, confirmName: input.confirmName,
  }));
}

module.exports = { registerSpaceLifecycleIpc };
