/** Cuentas y contenedores a los que llega la conexión. Solo lectura. */
import type { tagmanager_v2 } from 'googleapis';
import { wrapGtmError } from '../../lib/errors.js';
import { listAllPages } from './paths.js';

export async function listAccounts(api: tagmanager_v2.Tagmanager): Promise<Array<{ accountId: string; name: string }>> {
  try {
    const accounts = await listAllPages(async (pageToken) => {
      const { data } = await api.accounts.list({ pageToken });
      return [data.account, data.nextPageToken];
    });
    return accounts.map((a) => ({ accountId: a.accountId ?? '', name: a.name ?? '' }));
  } catch (error) {
    throw wrapGtmError(error, 'listAccounts()');
  }
}

export async function listContainers(
  api: tagmanager_v2.Tagmanager,
  accountId: string
): Promise<Array<{ containerId: string; name: string; publicId: string }>> {
  try {
    const containers = await listAllPages(async (pageToken) => {
      const { data } = await api.accounts.containers.list({ parent: `accounts/${accountId}`, pageToken });
      return [data.container, data.nextPageToken];
    });
    return containers.map((c) => ({
      containerId: c.containerId ?? '',
      name: c.name ?? '',
      publicId: c.publicId ?? '',
    }));
  } catch (error) {
    throw wrapGtmError(error, `listContainers(${accountId})`);
  }
}
