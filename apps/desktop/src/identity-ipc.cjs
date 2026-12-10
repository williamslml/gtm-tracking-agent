/**
 * Canales `identity:*`. Solo los atiende la ventana de la aplicación y cada uno
 * acepta exactamente los campos indicados, como texto y con largo acotado. La
 * contraseña nunca vuelve a la interfaz ni se registra.
 */
const LIMITS = Object.freeze({ email: 320, password: 1024, displayName: 200, link: 4096, key: 200 });

function readInput(input, fields, flags = []) {
  if (input === undefined && fields.length === 0) return {};
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.getPrototypeOf(input) !== Object.prototype) {
    throw new Error('Solicitud inválida.');
  }
  const value = {};
  for (const key of Object.keys(input)) if (!fields.includes(key) && !flags.includes(key)) throw new Error('Solicitud inválida.');
  for (const field of fields) {
    if (typeof input[field] !== 'string' || input[field].length > LIMITS[field]) throw new Error('Solicitud inválida.');
    value[field] = input[field];
  }
  // Opciones de sí o no: si vienen, tienen que ser booleanas.
  for (const flag of flags) {
    if (input[flag] === undefined) continue;
    if (typeof input[flag] !== 'boolean') throw new Error('Solicitud inválida.');
    value[flag] = input[flag];
  }
  return value;
}

function registerIdentityIpc({ ipcMain, assertSender, identity }) {
  function handle(channel, fields, handler, flags = []) {
    ipcMain.handle(channel, async (event, input) => {
      assertSender(event);
      return handler(readInput(input, fields, flags));
    });
  }

  handle('identity:session', [], () => identity.session());
  handle('identity:sign-in', ['email', 'password'], (input) => identity.signIn(input), ['remember']);
  handle('identity:sign-up', ['email', 'password'], (input) => identity.signUp(input));
  handle('identity:unlock', ['password'], (input) => identity.unlock(input));
  handle('identity:set-profile', ['displayName'], (input) => identity.setProfile(input));
  handle('identity:accept-invitation', ['link', 'email', 'password', 'displayName'], (input) => identity.acceptInvitation(input));
  handle('identity:reset-password', ['link', 'password'], (input) => identity.resetPassword(input));
  handle('identity:notices', [], () => identity.notices());
  handle('identity:dismiss-notices', [], () => identity.dismissNotices());
  handle('identity:update-old-password', ['password'], (input) => identity.updateOldPassword(input));
  handle('identity:sign-out', [], async () => { await identity.signOut(); });
  handle('identity:token', [], () => identity.token());
  handle('identity:space-attestation', ['key'], (input) => identity.spaceAttestation(input.key));
}

module.exports = { registerIdentityIpc };
