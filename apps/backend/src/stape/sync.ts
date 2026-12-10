/**
 * Botón «Sincronizar»: vuelve a leer lo que la cuenta de la persona puede ver.
 * No hay sincronización automática.
 */
import { AppError } from '../lib/errors.js';
import { callStape, reconnectError, type StapeCall } from './gateway.js';
import { readRecord, updateRecord, type GoogleSnapshot } from './store.js';

const MAX_PAGES = 100;

type Row = Record<string, unknown>;

const rows = (value: unknown): Row[] => (Array.isArray(value) ? (value.filter((item) => item && typeof item === 'object') as Row[]) : []);
const text = (value: unknown): string => (typeof value === 'string' ? value : '');
const lastSegment = (value: unknown): string => text(value).split('/').pop() ?? '';

async function readGtm(call: StapeCall, userId: string): Promise<GoogleSnapshot['gtm']> {
  // El servidor exige `accountId` en el esquema aunque listar no lo use.
  const listed = (await call('sync', userId, 'gtm', 'gtm_account', { action: 'list', accountId: '0' })) as Row;
  const accounts: GoogleSnapshot['gtm'] = [];
  // En serie: los límites de uso de Stape no están publicados.
  for (const account of rows(listed.account ?? listed.data)) {
    const accountId = text(account.accountId);
    if (!accountId) continue;
    const containers: GoogleSnapshot['gtm'][number]['containers'] = [];
    for (let page = 1; page <= MAX_PAGES; page++) {
      const result = (await call('sync', userId, 'gtm', 'gtm_container', { action: 'list', accountId, page, itemsPerPage: 50 })) as Row;
      for (const container of rows(result.data ?? result.container)) {
        const usage = Array.isArray(container.usageContext) ? container.usageContext : [];
        // Los contenedores de servidor quedan fuera del producto.
        if (usage.includes('server')) continue;
        containers.push({ containerId: text(container.containerId), publicId: text(container.publicId), name: text(container.name) });
      }
      const pagination = result.pagination as { hasNextPage?: unknown } | undefined;
      if (pagination?.hasNextPage !== true) break;
      if (page === MAX_PAGES) throw new AppError('GTM_API_ERROR', 'Hay demasiados contenedores para sincronizar de una vez.');
    }
    accounts.push({ accountId, name: text(account.name), containers });
  }
  return accounts;
}

async function readGa4(call: StapeCall, userId: string): Promise<GoogleSnapshot['ga4']> {
  const result = await call('sync', userId, 'ga4', 'get_account_summaries');
  // El servidor responde con la lista directa; se admite también envuelta.
  const summaries = Array.isArray(result) ? result : ((result as Row | null)?.result ?? (result as Row | null)?.account_summaries);
  // Una forma desconocida es un error: mostrarla vacía parecería que no hay propiedades.
  if (!Array.isArray(summaries)) throw new AppError('GA4_API_ERROR', 'Stape devolvió una lista de GA4 que no se pudo leer. Inténtalo nuevamente.');
  return rows(summaries).map((summary) => ({
    accountId: lastSegment(summary.account),
    name: text(summary.display_name ?? summary.displayName),
    properties: rows(summary.property_summaries ?? summary.propertySummaries).map((property) => ({
      propertyId: lastSegment(property.property),
      name: text(property.display_name ?? property.displayName),
    })),
  }));
}

export interface SyncResult {
  snapshot: GoogleSnapshot;
  /** Servicios que no se pudieron leer; se conserva lo anterior de cada uno. */
  failed: Array<{ server: 'gtm' | 'ga4'; message: string }>;
}

export function createSync(call: StapeCall = callStape, now: () => Date = () => new Date()) {
  const running = new Map<string, Promise<SyncResult>>();

  async function run(userId: string): Promise<SyncResult> {
    const record = await readRecord(userId);
    if (!record.gtm?.tokens && !record.ga4?.tokens) throw reconnectError('gtm');
    const failed: SyncResult['failed'] = [];
    const read = async <T>(server: 'gtm' | 'ga4', reader: () => Promise<T[]>, previous: T[]): Promise<T[]> => {
      if (!record[server]?.tokens) return [];
      try {
        return await reader();
      } catch (error) {
        if (!(error instanceof AppError)) throw error;
        failed.push({ server, message: error.message });
        return previous;
      }
    };
    const snapshot: GoogleSnapshot = {
      syncedAt: now().toISOString(),
      gtm: await read('gtm', () => readGtm(call, userId), record.snapshot?.gtm ?? []),
      ga4: await read('ga4', () => readGa4(call, userId), record.snapshot?.ga4 ?? []),
    };
    // Si nada se pudo leer, no se presenta como una sincronización nueva.
    const connected = (['gtm', 'ga4'] as const).filter((server) => record[server]?.tokens);
    if (failed.length === connected.length) {
      if (record.snapshot) snapshot.syncedAt = record.snapshot.syncedAt;
      return { snapshot, failed };
    }
    await updateRecord(userId, (current) => {
      current.snapshot = snapshot;
    });
    return { snapshot, failed };
  }

  /** Dos clics seguidos comparten la misma sincronización. */
  function sync(userId: string): Promise<SyncResult> {
    const current = running.get(userId);
    if (current) return current;
    const next = run(userId).finally(() => running.delete(userId));
    running.set(userId, next);
    return next;
  }

  async function snapshot(userId: string): Promise<GoogleSnapshot | null> {
    return (await readRecord(userId)).snapshot ?? null;
  }

  return { sync, snapshot };
}

export const googleSync = createSync();
