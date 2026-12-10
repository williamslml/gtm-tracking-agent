/**
 * Canales `chats:*` del historial de chat privado. Solo los atiende la ventana de
 * la aplicación y cada uno valida forma y tamaño. La clave de datos nunca sale
 * del proceso principal: la interfaz solo envía y recibe conversaciones en claro.
 */
const CONVERSATION_ID = /^[A-Za-z0-9._:-]{1,128}$/;
/** Tope de una conversación en claro, antes de comprimirla. */
const MAX_CONVERSATION_CHARACTERS = 16 * 1024 * 1024;

const invalid = () => new Error('Solicitud inválida.');

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;
}

const isTimestamp = (value) => Number.isSafeInteger(value) && value > 0;

function readPull(input) {
  if (input === undefined) return {};
  if (!isPlainObject(input)) throw invalid();
  for (const key of Object.keys(input)) if (key !== 'since' && key !== 'syncId') throw invalid();
  const value = {};
  if (input.since !== undefined) {
    if (typeof input.since !== 'string' || !/^(0|[1-9][0-9]{0,15})$/.test(input.since)) throw invalid();
    value.since = input.since;
  }
  if (input.syncId !== undefined) {
    if (typeof input.syncId !== 'string' || input.syncId.length > 64) throw invalid();
    value.syncId = input.syncId;
  }
  return value;
}

function readConversation(input) {
  if (!isPlainObject(input) || typeof input.id !== 'string' || !CONVERSATION_ID.test(input.id) ||
      typeof input.title !== 'string' || !Array.isArray(input.messages) || !isTimestamp(input.updatedAt) ||
      (input.changedAt !== undefined && !isTimestamp(input.changedAt))) throw invalid();
  let serialized;
  try { serialized = JSON.stringify(input); } catch { throw invalid(); }
  if (serialized.length > MAX_CONVERSATION_CHARACTERS) throw invalid();
  // Copia sin prototipos ni valores que no sean JSON.
  return JSON.parse(serialized);
}

function readRemoval(input) {
  if (!isPlainObject(input) || Object.keys(input).some((key) => key !== 'id' && key !== 'deletedAt') ||
      typeof input.id !== 'string' || !CONVERSATION_ID.test(input.id) || !isTimestamp(input.deletedAt)) throw invalid();
  return { id: input.id, deletedAt: input.deletedAt };
}

function registerChatIpc({ ipcMain, assertSender, chats }) {
  function handle(channel, read, handler) {
    ipcMain.handle(channel, async (event, input) => {
      assertSender(event);
      return handler(read(input));
    });
  }

  handle('chats:status', (input) => { if (input !== undefined) throw invalid(); }, () => chats.status());
  handle('chats:pull', readPull, (input) => chats.pull(input));
  handle('chats:push', readConversation, (conversation) => chats.push(conversation));
  handle('chats:remove', readRemoval, (input) => chats.remove(input));
}

module.exports = { registerChatIpc, readConversation, readPull, readRemoval };
