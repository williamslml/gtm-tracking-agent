/**
 * Orquestación de "revocar todas las propiedades de una organización" y
 * "desconectar la conexión de la organización" — separado de
 * `organization-google-connection.ts` a propósito: ese archivo lo importa
 * `client.ts` (para `disconnectPropertyWithRevoke`/`reconnectPropertyWithGrant`),
 * y este de acá necesita `client.ts` — juntar los dos en un solo archivo
 * crearía un ciclo estático real entre `organization-google-connection.ts` y
 * `client.ts` (gap real encontrado: un ciclo así hace que un `import()`
 * dinámico dentro de la cadena no resuelva contra el registro de mocks de
 * Vitest en algunos tests — `vi.mock('.../auth.js', ...)` terminaba
 * devolviendo el `auth` real en vez del mockeado). Nunca es llamado desde
 * `client.ts`.
 */
import { and, eq, isNull } from 'drizzle-orm';
import { db } from '../db/client.js';
import { account, gtmProperties, organizationGoogleConnections } from '../db/schema.js';
import { childLogger } from '../lib/logger.js';
import { getProperty, revokePropertyGtmAccess, setPropertyDisconnected } from './client.js';
import {
  getOrganizationGoogleConnection,
  resolveOrganizationGoogleCredentialBestEffort,
} from './organization-google-connection.js';

const log = childLogger('gtm.organization-google-connection-revoke');

/**
 * Revoca de verdad en GTM el acceso de las dos Service Accounts sobre TODAS
 * las propiedades CONECTADAS de esta organización, y las marca
 * desconectadas. Mejor esfuerzo sobre GTM (nunca bloquea por un fallo
 * externo), devuelve los motivos para que la UI avise.
 */
export async function revokeAndDisconnectOrganizationProperties(
  organizationId: string
): Promise<{ disconnected: string[]; revokeFailures: string[] }> {
  const properties = await db
    .select({ alias: gtmProperties.alias })
    .from(gtmProperties)
    .where(and(eq(gtmProperties.organizationId, organizationId), isNull(gtmProperties.disconnectedAt)));
  if (properties.length === 0) return { disconnected: [], revokeFailures: [] };

  const credential = await resolveOrganizationGoogleCredentialBestEffort(organizationId);
  const disconnected: string[] = [];
  const revokeFailures: string[] = [];
  for (const { alias } of properties) {
    const property = await getProperty(alias);
    revokeFailures.push(...(await revokePropertyGtmAccess(property, credential)));
    await setPropertyDisconnected(alias, true);
    disconnected.push(alias);
  }
  return { disconnected, revokeFailures };
}

/**
 * Desconecta la conexión de la organización: revoca+desconecta sus
 * propiedades, borra la fila de conexión, y borra la fila `account` SOLO si
 * ninguna otra organización la referencia y su `providerId` no es 'google'
 * (una fila 'google' es además la identidad de LOGIN de esa persona — jamás
 * se borra desde acá).
 */
export async function disconnectOrganizationGoogleConnection(
  organizationId: string
): Promise<{ disconnected: string[]; revokeFailures: string[] }> {
  const connection = await getOrganizationGoogleConnection(organizationId);
  const result = await revokeAndDisconnectOrganizationProperties(organizationId);
  await db
    .delete(organizationGoogleConnections)
    .where(eq(organizationGoogleConnections.organizationId, organizationId));

  if (connection && connection.providerId !== 'google') {
    const [stillReferenced] = await db
      .select({ organizationId: organizationGoogleConnections.organizationId })
      .from(organizationGoogleConnections)
      .where(eq(organizationGoogleConnections.accountId, connection.accountId));
    if (!stillReferenced) {
      await db.delete(account).where(eq(account.id, connection.accountId));
    }
  }
  log.info({ organizationId }, 'conexión de Google de la organización eliminada');
  return result;
}
