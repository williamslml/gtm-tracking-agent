/**
 * En qué webs están unos contenedores sin registrar que la persona dijo que son de un cliente: lo que
 * muestra lo publicado y, si no, la GA4 que también indicó. La conexión llega a varios clientes, así
 * que se comprueba todo antes de leer nada. Aquí no se escribe ni se abre ninguna dirección.
 */
import { runFullReport } from '../ga4/report.js';
import { AppError } from '../lib/errors.js';
import type { Operation } from '../lib/operation.js';
import { googleSync } from '../stape/sync.js';
import type { GoogleSnapshot } from '../stape/store.js';
import { PERIOD, measurementIdsOf } from './client-analysis.js';
import { fingerprint, readConventions, scopeChoicesOf } from './client-notes.js';
import { getGtmClient, listProperties, type GtmPropertyRecord } from './client.js';
import { hostsShownBy, installedOn } from './installed-on.js';
import { isInstructionLike, safeName } from './style.js';

/** Las filas de host alcanzan de sobra; más serían hosts inventados. */
const MAX_HOST_ROWS = 10_000;

export interface ContainerRef {
  accountId: string;
  containerId: string;
}

export interface ContainerSites extends ContainerRef {
  publicId: string;
  name: string;
  measurementIds: string[];
  source: 'container' | 'ga4' | 'missing';
  hosts: string[];
}

export interface SitesFound {
  containers: ContainerSites[];
  ga4: Array<{ propertyId: string; name: string; hosts: string[] }>;
  notReviewed: string[];
}

const shown = (name: string) => (isInstructionLike(name) ? '(nombre oculto)' : safeName(name));
const reasonOf = (error: unknown) => (error instanceof AppError ? error.message : 'no se pudo leer.');
const isQuota = (error: unknown) => error instanceof AppError && error.code.endsWith('QUOTA_EXCEEDED');

function lookup(snapshot: GoogleSnapshot, { accountId, containerId }: ContainerRef) {
  return snapshot.gtm
    .find((account) => account.accountId === accountId)
    ?.containers.find((item) => item.containerId === containerId);
}

async function assertOfClient(client: string, containers: readonly ContainerRef[], ga4: readonly string[]) {
  let snapshot = (await googleSync.snapshot()) ?? (await googleSync.sync()).snapshot;
  if (containers.some((item) => !lookup(snapshot, item))) snapshot = (await googleSync.sync()).snapshot;
  const others = (await listProperties({ includeDisconnected: true })).filter((property) => property.client !== client);
  const choices = scopeChoicesOf(readConventions(client));
  const found = containers.map((item) => {
    const container = lookup(snapshot, item);
    if (!container)
      throw new AppError(
        'VALIDATION_ERROR',
        `Tu conexión no llega al contenedor ${item.containerId}. Revisa la lista con gtm_list_accounts.`
      );
    const taken = others.some((property) => property.containerId === item.containerId);
    if (taken || choices.containers.includes(fingerprint(item.containerId))) {
      throw new AppError(
        'VALIDATION_ERROR',
        `El contenedor ${container.publicId} ${taken ? 'ya es de otro cliente' : 'quedó anotado como ajeno a este cliente'}: no se lee.`
      );
    }
    return { ...item, publicId: container.publicId, name: container.name };
  });
  for (const id of ga4) {
    const taken = others.some(
      (property) => property.ga4PropertyId === id || property.otherGa4.some((link) => link.propertyId === id)
    );
    if (taken || choices.ga4.includes(fingerprint(id))) {
      throw new AppError(
        'VALIDATION_ERROR',
        `La propiedad de GA4 "${id}" ${taken ? 'ya es de otro cliente' : 'quedó anotada como ajena a este cliente'}: no se lee.`
      );
    }
  }
  return { snapshot, found };
}

export async function findContainerSites(
  client: string,
  containers: readonly ContainerRef[],
  ga4: readonly string[] = [],
  operation: Operation = {}
): Promise<SitesFound> {
  const { snapshot, found } = await assertOfClient(client, containers, ga4);
  const notReviewed: string[] = [];
  const total = found.length + ga4.length;
  let done = 0;
  const step = (message: string) => {
    operation.signal?.throwIfAborted();
    operation.progress?.(done++, total, message);
  };

  const read: Array<(typeof found)[number] & { measurementIds: string[]; hosts: string[] }> = [];
  let gtmBlocked = false;
  for (const container of found) {
    step(`Leyendo ${container.publicId}`);
    const empty = { ...container, measurementIds: [], hosts: [] };
    if (gtmBlocked) {
      notReviewed.push(`${container.publicId}: no se leyó porque se agotó el límite de consultas de Tag Manager.`);
      read.push(empty);
      continue;
    }
    try {
      // Sin registrar no hay propiedad: para leer lo publicado bastan la cuenta y el contenedor.
      const live = await getGtmClient().getLiveVersion({
        alias: container.publicId,
        accountId: container.accountId,
        containerId: container.containerId,
      } as GtmPropertyRecord);
      if (!live?.containerVersionId || live.containerVersionId === '0') {
        notReviewed.push(`${container.publicId}: todavía no tiene una versión publicada.`);
        read.push(empty);
      } else
        read.push({
          ...container,
          measurementIds: measurementIdsOf(live),
          hosts: hostsShownBy(live).filter((host) => !isInstructionLike(host)),
        });
    } catch (error) {
      operation.signal?.throwIfAborted();
      notReviewed.push(`${container.publicId}: ${reasonOf(error)}`);
      gtmBlocked = isQuota(error);
      read.push(empty);
    }
  }

  const analytics: SitesFound['ga4'] = [];
  for (const propertyId of new Set(ga4)) {
    step('Leyendo GA4');
    try {
      const report = await runFullReport(
        { propertyId, dateRanges: [{ ...PERIOD }], dimensions: ['hostName'], metrics: ['eventCount'] },
        MAX_HOST_ROWS
      );
      const hosts = report.rows
        .sort((a, b) => (b.metrics[0] ?? 0) - (a.metrics[0] ?? 0))
        .map((row) => (row.dimensions[0] ?? '').toLowerCase())
        .filter((host) => !isInstructionLike(host));
      const name =
        snapshot.ga4.flatMap((account) => account.properties).find((item) => item.propertyId === propertyId)?.name ??
        '';
      analytics.push({
        propertyId,
        name: shown(name),
        hosts: installedOn({ person: [], container: [], ga4: hosts, registered: null }).hosts,
      });
    } catch (error) {
      operation.signal?.throwIfAborted();
      notReviewed.push(`GA4 ${propertyId}: ${reasonOf(error)}`);
    }
  }
  operation.signal?.throwIfAborted();

  // La conexión no dice de qué GA4 es un ID de medición: solo se le atribuye sin ambigüedad posible.
  const silent = read.filter((item) => item.hosts.length === 0 && item.measurementIds.length > 0);
  const oneId = new Set(silent.flatMap((item) => item.measurementIds)).size === 1;
  const only = analytics.length === 1 && new Set(ga4).size === 1 && oneId ? analytics[0]!.hosts : [];
  return {
    containers: read.map(({ hosts, name, ...item }) => {
      const at = installedOn({
        person: [],
        container: hosts,
        ga4: item.measurementIds.length > 0 ? only : [],
        registered: null,
      });
      return { ...item, name: shown(name), source: at.source as ContainerSites['source'], hosts: at.hosts };
    }),
    ga4: analytics,
    notReviewed,
  };
}
