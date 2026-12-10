/**
 * "Conecté por casualidad la cuenta de Google equivocada, no puedo
 * desvincularme y conectar otra" (pedido explícito del usuario) — mostrar
 * qué cuenta está conectada antes de desvincularla: `authClient.listAccounts()`
 * solo trae el `accountId` opaco de Google (su ID interno, no el email), y
 * pedirle el email a la API de Google en vivo (`accountInfo`) es una llamada
 * de red extra y un punto más de falla para algo que ya tenemos guardado: el
 * `id_token` (JWT) que Google mandó en el login/link original YA trae el
 * email como claim. Decodificarlo player-side, sin verificar la firma —
 * alcanza para mostrarlo en la UI, nunca se usa para autorizar nada.
 *
 * Desvincular YA NO pasa directo por el endpoint genérico de better-auth
 * (`authClient.unlinkAccount`) — desde que `gtm_properties.grantedViaAccountId`
 * existe (ver google-account-replacement.ts), borrar la fila `account` sin
 * revocar antes el acceso real en GTM de las propiedades que dependían de
 * ella chocaría contra la foreign key (mismo bug que el fix de reemplazo de
 * cuenta, acá sin ningún hook que lo dispare porque no hay cuenta nueva de
 * por medio). Esta ruta hace lo mismo que hace `handleGoogleAccountReplaced`
 * para la cuenta vieja, y RECIÉN DESPUÉS llama a `auth.api.unlinkAccount`
 * server-side (mismo endpoint real de better-auth, invocado con los headers
 * de la request para que su propio chequeo de sesión/pertenencia siga
 * aplicando tal cual).
 *
 * Esta cuenta es la de LOGIN únicamente (`providerId='google'`) —
 * `hasGtmOnboardingScope` se sacó del GET: el permiso de administrar
 * usuarios de GTM ahora vive en la conexión de la organización
 * (`GET /api/organizations/active/google-connection`, ver
 * src/gtm/organization-google-connection-routes.ts y ARCHITECTURE.md 13.7),
 * no en esta cuenta personal.
 */
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { fromNodeHeaders } from 'better-auth/node';
import { z } from 'zod';
import { auth } from './auth.js';
import { db } from '../db/client.js';
import { account } from '../db/schema.js';
import { findMostRecentAccountForProvider } from '../gtm/credentials.js';
import { revokeAndDisconnectPropertiesForAccount } from '../gtm/google-account-replacement.js';
import { decodeEmailFromIdToken } from '../gtm/organization-google-connection.js';
import { AppError } from '../lib/errors.js';
import { requireSession } from '../lib/session-auth.js';

const unlinkBodySchema = z.object({ accountId: z.string().min(1) });

export function registerGoogleAccountRoutes(app: FastifyInstance): void {
  app.get('/api/auth-extra/google-account', async (request) => {
    const session = await requireSession(request);
    const googleAccount = await findMostRecentAccountForProvider(session.userId, 'google');
    if (!googleAccount) return { connected: false as const };
    return {
      connected: true as const,
      accountId: googleAccount.id,
      email: decodeEmailFromIdToken(googleAccount.idToken),
    };
  });

  app.post('/api/auth-extra/google-account/unlink', async (request) => {
    const session = await requireSession(request);
    const { accountId } = unlinkBodySchema.parse(request.body);

    const [accountRow] = await db.select().from(account).where(eq(account.id, accountId));
    if (!accountRow || accountRow.userId !== session.userId || accountRow.providerId !== 'google') {
      throw new AppError('VALIDATION_ERROR', 'Esa cuenta de Google no existe o no te pertenece.');
    }

    // Pre-chequeo del único modo de falla determinista de better-auth
    // (`auth.api.unlinkAccount` rechaza con FAILED_TO_UNLINK_LAST_ACCOUNT
    // cuando es la única cuenta del usuario y `allowUnlinkingAll` no está
    // activo — ver node_modules/better-auth/dist/api/routes/account.mjs).
    // Sin esto el rechazo ocurría DESPUÉS de revocar: el usuario quedaba con
    // la cuenta todavía vinculada pero todas sus propiedades desconectadas y
    // el acceso de las Service Accounts revocado de verdad en GTM (estado a
    // medio camino real, hallazgo de auditoría 2026-09-18). El conteo es
    // idéntico al de better-auth: TODAS las cuentas del usuario, sin importar
    // el provider.
    const userAccounts = await db.select({ id: account.id }).from(account).where(eq(account.userId, session.userId));
    if (userAccounts.length === 1) {
      throw new AppError(
        'VALIDATION_ERROR',
        'No puedes desvincular tu única forma de iniciar sesión. Conecta otra cuenta de Google antes de desvincular esta.'
      );
    }

    await revokeAndDisconnectPropertiesForAccount(
      accountRow.id,
      session.userId,
      session.activeOrganizationId ?? undefined
    );

    try {
      await auth.api.unlinkAccount({ headers: fromNodeHeaders(request.headers), body: { accountId } });
    } catch (error) {
      // Llegado acá, el paso destructivo ya se aplicó (propiedades
      // desconectadas, permisos revocados en GTM, referencia a la cuenta
      // soltada). No hay rollback posible —se revocó acceso real en GTM—, así
      // que el mensaje lo dice tal cual y aclara que reintentar es seguro: la
      // primera parte quedó sin trabajo pendiente y better-auth vuelve a
      // intentar solo el borrado de la fila `account`.
      throw new AppError(
        'EXTERNAL_SERVICE_ERROR',
        `Se desconectaron tus propiedades y se revocó su acceso en GTM, pero no se pudo desvincular la cuenta de Google: ${
          error instanceof Error ? error.message : 'error desconocido'
        }. Puedes intentar desvincularla nuevamente sin riesgo.`
      );
    }

    return { status: true };
  });
}
