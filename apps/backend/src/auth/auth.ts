/**
 * Better Auth — identidad real de usuarios (reemplaza el mock
 * `CURRENT_USER_ID` de ui/ y el token compartido interino de
 * src/lib/api-auth.ts, ver el plan de multi-tenancy). Elegido sobre
 * Auth.js/NextAuth por su plugin de Organization (multi-tenant nativo,
 * `better-auth/plugins/organization`) — ver CLAUDE.md sobre no reabrir esta
 * decisión sin razón técnica nueva.
 *
 * Login por email+contraseña (`emailAndPassword`) + nombre de usuario único
 * (`plugins/username`) + Google como método adicional (`socialProviders.google`,
 * ver el flujo de conexión de Google) — todos coexisten. El magic link YA NO
 * es un método de login general: se sacó el plugin `magicLink` — el
 * mecanismo de invitación (`organization.sendInvitationEmail`, más abajo), el
 * de recuperar contraseña (`emailAndPassword.sendResetPassword`) y el de
 * confirmar el correo (`emailVerification.sendVerificationEmail`) son los
 * únicos "link por email" que quedan, cada uno con su propio flujo de
 * completar cuenta (ver apps/frontend/app/accept-invitation y
 * apps/frontend/app/reset-password). Ninguno de esos callbacks de envío debe
 * relanzar el error: si el envío de mail falla, Better Auth lo propagaría
 * como 500 al cliente en vez de loguearlo y seguir.
 *
 * Verificación de email — NO bloquea el login (`requireEmailVerification` no
 * se setea a propósito): una cuenta creada por email+contraseña queda
 * navegando la app normalmente sin confirmar, con el banner de
 * apps/frontend/components/verify-email-banner.tsx avisando cuántos días
 * quedan. Si no confirma dentro de `UNVERIFIED_ACCOUNT_RETENTION_DAYS` días
 * (src/auth/unverified-account-cleanup.ts), el cron diario la borra de
 * verdad. Una cuenta que entra por Google llega con `emailVerified: true`
 * desde el propio proveedor (Better Auth lo setea solo), así que en la
 * práctica esto solo aplica a altas por email+contraseña — sin necesidad de
 * distinguir el proveedor a mano.
 *
 * `baseURL` apunta al origen de la UI (APP_BASE_URL, no al del backend
 * Fastify) a propósito: los links de invitación/recuperar-contraseña que
 * recibe el usuario tienen que ser navegables desde el navegador y terminar
 * en el mismo origen que sirve la app — no en el del backend, que es una API
 * JSON sin páginas. `basePath` queda en su default (`/api/auth`) porque
 * ui/app/api/auth/[...path]/route.ts reenvía ese mismo path 1:1 (sin
 * reescribirlo) al `/api/auth/*` real del backend — ver src/auth/routes.ts.
 *
 * IMPORTANTE — regla no negociable (CLAUDE.md/SECURITY.md §0): este
 * `socialProviders.google` es el Client de OAuth de LOGIN únicamente. NUNCA
 * se le agregan scopes de `tagmanager.publish`, `tagmanager.edit.*` ni
 * `tagmanager.manage.users` acá ni en ningún `linkSocial` sobre este mismo
 * `providerId` — Google (`include_granted_scopes`) y Better Auth (`linkSocial`
 * actualiza la misma fila `account`) hacen que cualquier scope pedido sobre
 * este Client quede mezclado con los demás ya otorgados, sin aislamiento
 * posible. La publicación y edición reales siguen 100% en las Service
 * Accounts compartidas (`src/gtm/client.ts`) — ninguna cuenta personal edita
 * ni publica directamente. El permiso de administrar usuarios de GTM
 * (`tagmanager.manage.users`) vive en un Client SEPARADO y dedicado,
 * `genericOAuth` con `providerId='gtm-org-admin'` (ver más abajo) — antes
 * vivía acá mismo, hasta que el rediseño de conexión por-organización
 * (`docs/ARCHITECTURE.md` 13.7) lo movió para que su scope nunca se mezcle
 * con el de login. Precedente real de un segundo Client dedicado en este
 * proyecto: `providerId='gtm-publish'` (se sacó del todo cuando el producto
 * dejó de tener credenciales de publicación por-usuario, ver
 * la razón de sacarlo no fue que un Client separado
 * fuera mala idea, fue que ese propósito dejó de existir).
 */
import { betterAuth } from 'better-auth';
import { createAuthMiddleware } from 'better-auth/api';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { genericOAuth } from 'better-auth/plugins/generic-oauth';
import { organization } from 'better-auth/plugins/organization';
import { username } from 'better-auth/plugins/username';
import { db } from '../db/client.js';
import * as schema from '../db/schema.js';
import { getEmailGateway } from '../notifications/resend-gateway.js';
import { APP_NAME } from '../config/app.js';
import { childLogger } from '../lib/logger.js';
import {
  detachPropertiesOnOrganizationDeleted,
  revokeAccessAfterLeave,
  revokeAccessOnMemberRemoved,
} from './property-access-cleanup.js';
import { handleGoogleAccountReplaced } from '../gtm/google-account-replacement.js';
import { seedDefaultKnowledgeForOrganization } from '../gtm/knowledge-seed.js';
import { ORG_ADMIN_PROVIDER_ID } from '../gtm/credentials.js';
import { UNVERIFIED_ACCOUNT_RETENTION_DAYS } from './unverified-account-cleanup.js';
import { upsertNotificationPreferences } from '../notifications/preferences.js';

const log = childLogger('auth');

/**
 * Solo se registra si las credenciales reales ya existen — mientras se
 * termina de crear el OAuth Client en Google Cloud, la app arranca igual, con el
 * login por magic link funcionando solo. Nunca lanza por falta de env.
 */
const googleClientId = process.env.GOOGLE_OAUTH_CLIENT_ID;
const googleClientSecret = process.env.GOOGLE_OAUTH_CLIENT_SECRET;
export const googleLoginConfigured = Boolean(googleClientId && googleClientSecret);

if (!googleLoginConfigured) {
  log.warn('GOOGLE_OAUTH_CLIENT_ID/SECRET no configuradas — login con Google deshabilitado, solo email+contraseña');
}

/**
 * Gap real encontrado en auditoría: `advanced.ipAddress.trustedProxies` sin
 * configurar. Better Auth resuelve la IP del cliente leyendo directo el
 * header `X-Forwarded-For` (`getIP`, `@better-auth/core/utils/ip`), que es
 * la base de su rate limiting por defecto (3 intentos/10s en
 * sign-in/sign-up/change-password, ver `getDefaultSpecialRules()`) —
 * DEPLOYMENT.md recomienda Railway/Render/Fly.io, los tres detrás de un
 * proxy que agrega ese header. Sin `trustedProxies`: (a) un header con más
 * de un valor (proxy encadenado, o un cliente que directamente manda su
 * propio `X-Forwarded-For` con 2 valores) hace que `getIP` devuelva `null`,
 * y el rate limit completo cae a UN SOLO balde compartido entre TODOS los
 * usuarios de ese path — cualquiera agota el cupo de todos, un DoS real de
 * disponibilidad, no solo un gap de seguridad; (b) con un solo valor, se
 * confía en él a ciegas sin confirmar que vino de verdad de un proxy
 * conocido (el mismo vector clásico de IP spoofing vía X-Forwarded-For).
 * `TRUSTED_PROXY_CIDRS` (ver ENVIRONMENT.md) tiene que declarar los rangos
 * reales del proveedor elegido antes de desplegar a producción — sin
 * configurar, development/test siguen funcionando igual (getIP cae a
 * localhost ahí de todos modos), así que esto nunca bloquea el arranque.
 */
const trustedProxyCidrs = (process.env.TRUSTED_PROXY_CIDRS ?? '')
  .split(',')
  .map((entry) => entry.trim())
  .filter(Boolean);

if (trustedProxyCidrs.length === 0 && process.env.NODE_ENV === 'production') {
  log.warn(
    'TRUSTED_PROXY_CIDRS no configurada en producción — el rate limiting de auth puede degradar a un balde compartido entre todos los usuarios, o confiar en un X-Forwarded-For sin verificar su origen. Ver ENVIRONMENT.md.'
  );
}

/**
 * Client de OAuth dedicado a la conexión de Google POR ORGANIZACIÓN (ver
 * comentario de cabecera del archivo y ARCHITECTURE.md 13.7) — solo pide
 * `tagmanager.manage.users` (más `openid`/`email`, necesarios para el
 * `id_token` del que sale el email que se muestra en Ajustes, ver
 * `getOrganizationGoogleConnection`, src/gtm/organization-google-connection.ts).
 * Sin estas env vars configuradas, conectar Google para una organización
 * sigue funcionando por el camino heredado: el mismo Client de login,
 * `providerId='google'` (ver `findMostRecentGtmAdminAccount`,
 * src/gtm/credentials.ts) — sin el aislamiento de scope, pero funcional.
 */
const googleOrgAdminClientId = process.env.GOOGLE_ORG_ADMIN_OAUTH_CLIENT_ID;
const googleOrgAdminClientSecret = process.env.GOOGLE_ORG_ADMIN_OAUTH_CLIENT_SECRET;
export const googleOrgAdminConfigured = Boolean(googleOrgAdminClientId && googleOrgAdminClientSecret);

if (!googleOrgAdminConfigured) {
  log.warn(
    'GOOGLE_ORG_ADMIN_OAUTH_CLIENT_ID/SECRET no configuradas — conectar Google por organización usa el Client de login (sin aislamiento de scope)'
  );
}

export const auth = betterAuth({
  appName: APP_NAME,
  hooks: {
    // `/organization/leave` borra la membresía sin pasar por `afterRemoveMember`:
    // sin esto, quien se iba conservaba sus roles por propiedad en las otras
    // sesiones abiertas (y los recuperaba si volvía a entrar).
    after: createAuthMiddleware(async (ctx) => {
      if (ctx.path !== '/organization/leave') return;
      // El hook no ve la sesión: el id sale de la membresía que devolvió el endpoint.
      const body = ctx.body as { organizationId?: unknown } | undefined;
      const returned = ctx.context.returned as { userId?: unknown } | null | undefined;
      await revokeAccessAfterLeave(body?.organizationId, returned instanceof Error ? undefined : returned?.userId);
    }),
  },
  baseURL: process.env.APP_BASE_URL,
  database: drizzleAdapter(db, {
    provider: 'sqlite',
    schema,
  }),
  emailAndPassword: {
    enabled: true,
    minPasswordLength: 8,
    // Pedido explícito del usuario: 24hs para los links por email (better-auth default acá es 1hs).
    resetPasswordTokenExpiresIn: 60 * 60 * 24,
    sendResetPassword: async ({ user, url }) => {
      try {
        const { ResetPasswordEmail } = await import('../notifications/templates/reset-password-email.js');
        await getEmailGateway().sendEmail({
          to: user.email,
          subject: `Recuperar tu contraseña de ${APP_NAME}`,
          react: ResetPasswordEmail({ url }),
        });
      } catch (error) {
        log.error({ err: error, email: user.email }, 'no se pudo enviar el email de recuperar contraseña');
      }
    },
  },
  emailVerification: {
    sendOnSignUp: true,
    // Mismo criterio que autoSignInAfterVerification de más abajo: no
    // relanzar — un fallo de envío no debe romper el signup con un 500.
    sendVerificationEmail: async ({ user, url }) => {
      try {
        const { VerifyEmailEmail } = await import('../notifications/templates/verify-email.js');
        await getEmailGateway().sendEmail({
          to: user.email,
          subject: `Confirma tu correo en ${APP_NAME}`,
          react: VerifyEmailEmail({ url, retentionDays: UNVERIFIED_ACCOUNT_RETENTION_DAYS }),
        });
      } catch (error) {
        log.error({ err: error, email: user.email }, 'no se pudo enviar el email de verificación');
      }
    },
    // Sin esto, verificar el correo en una pestaña distinta a la que tiene
    // la sesión (ej. desde el link del email en el celular) no deja
    // logueado — pedido explícito, coherente con que la verificación no
    // bloquea el login mientras tanto.
    autoSignInAfterVerification: true,
    // Pedido explícito del usuario: 24hs para los links por email (better-auth default acá es 1hs).
    expiresIn: 60 * 60 * 24,
  },
  account: {
    // Explícito, no implícito: por default (`enabled` no seteado, distinto
    // de `false`) Better Auth ya auto-vincula un login social a un `user`
    // existente con el mismo email siempre que ese `user.emailVerified` sea
    // true. Con `emailAndPassword` sin verificación de email obligatoria
    // (`requireEmailVerification` no seteado), una cuenta creada por
    // email+contraseña queda con `emailVerified: false` hasta confirmar —
    // un login por Google con el mismo email en ese caso NO auto-vincula
    // (crea/erroa aparte, según el flujo). Aceptable: es un caso borde raro
    // (mismo email en ambos métodos, sin confirmar el primero todavía).
    accountLinking: {
      enabled: true,
      // Sin esto, better-auth rechaza vincular una cuenta de Google con un
      // email distinto al de la sesión (LINKING_DIFFERENT_EMAILS_NOT_ALLOWED)
      // — un bloqueo real encontrado por el usuario: el email con el que se
      // registró en la app no tiene por qué ser el mismo que su cuenta de
      // Google con acceso admin a GTM (ej. se registró con un email
      // personal, pero GTM lo administra con su cuenta de Google del
      // trabajo). Vincular sigue exigiendo sesión propia — nunca se puede
      // vincular la cuenta de Google de otra persona.
      allowDifferentEmails: true,
    },
  },
  user: {
    changeEmail: {
      enabled: true,
      // El correo nuevo recibe el link de confirmación (prueba de que lo
      // controla) — el cambio recién se aplica cuando lo confirma desde ahí,
      // nunca de forma inmediata. Mismo criterio de no relanzar que el resto
      // de los callbacks de email de este archivo: un fallo de envío no debe
      // romper el pedido de cambio con un 500.
      sendChangeEmailConfirmation: async ({ user, newEmail, url }) => {
        try {
          const { ChangeEmailEmail } = await import('../notifications/templates/change-email.js');
          await getEmailGateway().sendEmail({
            to: newEmail,
            subject: `Confirma tu nuevo correo en ${APP_NAME}`,
            react: ChangeEmailEmail({ url, currentEmail: user.email, newEmail }),
          });
        } catch (error) {
          log.error({ err: error, currentEmail: user.email, newEmail }, 'no se pudo enviar el email de cambio de correo');
        }
      },
    },
  },
  // Ver el comentario de `trustedProxyCidrs` más arriba — vacío en dev/test
  // (Better Auth cae a localhost ahí de todos modos), obligatorio declarar
  // los rangos reales del proxy en producción antes de desplegar.
  advanced: {
    ipAddress: {
      trustedProxies: trustedProxyCidrs,
    },
  },
  // "Una sola cuenta general de Google por usuario, nunca dos" (pedido
  // explícito) — vincular una cuenta de Google DISTINTA a la ya vinculada
  // no la reemplaza sola (Better Auth crea una fila `account` nueva, ver
  // src/gtm/credentials.ts). Este hook corre después de esa creación:
  // revoca de verdad el acceso en GTM de las propiedades que dependían de
  // la cuenta vieja, las marca desconectadas, y borra la fila vieja — ver
  // src/gtm/google-account-replacement.ts para el detalle completo.
  databaseHooks: {
    user: {
      create: {
        // Gap real (encontrado por el usuario): sin esto, la fila de
        // `notification_preferences` recién se creaba cuando la persona
        // entraba a Ajustes → Notificaciones y guardaba a mano — hasta
        // entonces `sendPublishedEmail`/`sendRollbackEmail` no encontraban
        // ninguna preferencia y no mandaban nada, en silencio, aunque la UI
        // mostrara los checkboxes tildados por default. Con esto, todo
        // usuario nuevo arranca con notificaciones activas de verdad (email
        // de la cuenta, ambos avisos opcionales en `true`) sin tener que
        // pasar por esa pantalla primero.
        after: async (createdUser) => {
          await upsertNotificationPreferences({ userId: createdUser.id, email: createdUser.email });
        },
      },
    },
    account: {
      create: {
        after: async (createdAccount) => {
          await handleGoogleAccountReplaced(createdAccount);
        },
      },
    },
  },
  ...(googleLoginConfigured
    ? {
        socialProviders: {
          google: {
            clientId: googleClientId!,
            clientSecret: googleClientSecret!,
            // Sin `scope` propio: usa el default de Better Auth
            // (openid/email/profile) — ver comentario de cabecera sobre por
            // qué nunca se amplía acá.
            //
            // accessType/prompt — bug real encontrado (access_token
            // expirado ~1h después de vincular, y `account.refresh_token`
            // vacío en la fila real: el wizard de GTM y "Reconectar" se
            // rompían en silencio después de esa hora, con un 502 que no
            // decía por qué). Google solo emite `refresh_token` si el
            // request pide `access_type=offline`, y solo lo REEMITE en
            // logins siguientes si además se fuerza `prompt=consent` (si
            // no, para un usuario que ya había autorizado antes, Google
            // reautentica sin volver a mandarlo). Sin este `accessType`
            // NINGÚN login/link de Google de este proyecto llegó a guardar
            // un refresh_token nunca — no es específico del wizard de
            // onboarding, better-auth no expone `accessType`/`prompt`
            // por-llamada (`signIn.social`/`linkSocial` solo permiten
            // pisar `scopes`), así que tiene que ir acá, a nivel de
            // proveedor.
            accessType: 'offline',
            prompt: 'consent',
          },
        },
      }
    : {}),
  plugins: [
    // Nombre de usuario único (ver ARCHITECTURE.md) — agrega `username`/
    // `displayUsername` a `user`, con normalización a minúsculas y chequeo
    // de unicidad manejados por el plugin (`isUsernameAvailable`,
    // `signIn.username`), nunca a mano.
    username({ minUsernameLength: 3 }),
    organization({
      // Pedido explícito del usuario: 24hs para los links por email (better-auth default acá es 48hs).
      invitationExpiresIn: 60 * 60 * 24,
      // Invitación real por email — antes `organization.inviteMember(...)`
      // (ya usado en apps/frontend/components/members-panel.tsx) creaba la
      // fila en `invitation` pero nunca mandaba nada (gap real cerrado acá).
      // Better Auth no arma la URL sola (ver su doc de este callback) — la
      // construimos apuntando a la página de aceptar invitación del frontend.
      sendInvitationEmail: async (data) => {
        try {
          const { InvitationEmail } = await import('../notifications/templates/invitation-email.js');
          const url = `${process.env.APP_BASE_URL}/accept-invitation?id=${data.id}`;
          await getEmailGateway().sendEmail({
            to: data.email,
            subject: `Te invitaron a ${data.organization.name} en ${APP_NAME}`,
            react: InvitationEmail({
              url,
              organizationName: data.organization.name,
              inviterEmail: data.inviter.user.email,
            }),
          });
        } catch (error) {
          log.error(
            { err: error, email: data.email, organizationId: data.organization.id },
            'no se pudo enviar el email de invitación'
          );
        }
      },
      // Cierra un gap real (ver src/auth/property-access-cleanup.ts): sin
      // esto, sacar a alguien de la organización o borrarla dejaba
      // property_access huérfano/vigente.
      organizationHooks: {
        // Vocabulario por defecto de Knowledge (ver gtm/knowledge-seed.ts —
        // las descripciones se siembran sin las frases de ejemplo, pedido
        // explícito) — pedido explícito: toda
        // organización nueva lo tiene desde el día 1, sin alta manual.
        // Best-effort (loguea y sigue, ver el propio seedDefaultKnowledgeForOrganization):
        // un fallo del seed nunca debe bloquear que alguien se registre.
        afterCreateOrganization: async ({ organization }) => {
          await seedDefaultKnowledgeForOrganization(organization.id);
        },
        afterRemoveMember: async ({ member, organization }) => {
          await revokeAccessOnMemberRemoved(organization.id, member.userId);
        },
        // ANTES de borrar, no después: gtm_properties.organizationId y
        // property_access.organizationId referencian esta fila sin cascade
        // (a propósito, ver DATABASE.md) — con foreign_keys=ON (default de
        // better-sqlite3), el propio adapter.deleteOrganization() de Better
        // Auth fallaría con un error crudo de SQLite si todavía hay algo
        // apuntándole. afterDeleteOrganization nunca llegaría a correr.
        beforeDeleteOrganization: async ({ organization }) => {
          await detachPropertiesOnOrganizationDeleted(organization.id);
        },
      },
    }),
    ...(googleOrgAdminConfigured
      ? [
          genericOAuth({
            config: [
              {
                providerId: ORG_ADMIN_PROVIDER_ID,
                clientId: googleOrgAdminClientId!,
                clientSecret: googleOrgAdminClientSecret!,
                authorizationUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
                tokenUrl: 'https://oauth2.googleapis.com/token',
                // Red de seguridad si Google no manda id_token por algún
                // motivo — igual sale con openid en los scopes de abajo.
                userInfoUrl: 'https://openidconnect.googleapis.com/v1/userinfo',
                scopes: [
                  'openid',
                  'email',
                  'https://www.googleapis.com/auth/tagmanager.readonly',
                  'https://www.googleapis.com/auth/tagmanager.manage.users',
                ],
                // Mismo bug real ya documentado para socialProviders.google
                // más arriba en este archivo: sin esto, Google no emite (ni
                // reemite) refresh_token y la conexión se rompe en silencio
                // ~1h después de conectarla.
                accessType: 'offline',
                prompt: 'consent',
              },
            ],
          }),
        ]
      : []),
  ],
});
