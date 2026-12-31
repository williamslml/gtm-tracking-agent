/**
 * Limpieza de las versiones que crea el QA (`agent-qa-*`). Las que creó una persona, las
 * preparadas para publicar y las publicadas nunca se tocan.
 */
import { protectedVersionIds } from '../catalog/published.js';
import { AppError } from '../lib/errors.js';
import { childLogger } from '../lib/logger.js';
import { pause } from '../lib/operation.js';
import { getGtmClient, getProperty } from './client.js';

const log = childLogger('gtm.versions');

export const QA_VERSION_PREFIX = 'agent-qa-';
/** El entorno `latest` sirve la última versión creada: siempre se conserva alguna. */
const KEEP_QA_VERSIONS = 2;
const PAUSE_MS = 120;

export async function pruneQaVersions(propertyAlias: string): Promise<{ deleted: string[] }> {
  const client = getGtmClient();
  const property = await getProperty(propertyAlias);
  const [versions, isProtected] = await Promise.all([
    client.listVersions(property),
    protectedVersionIds(propertyAlias),
  ]);
  const candidates = versions
    .filter((version) => version.containerVersionId && version.name?.startsWith(QA_VERSION_PREFIX))
    .map((version) => version.containerVersionId!)
    .sort((a, b) => Number(b) - Number(a))
    .slice(KEEP_QA_VERSIONS)
    .filter((id) => !isProtected.has(id));
  const deleted: string[] = [];
  for (const id of candidates) {
    try {
      await client.deleteVersion(property, id);
      deleted.push(id);
      await pause(PAUSE_MS);
    } catch (error) {
      log.warn({ err: error, propertyAlias, containerVersionId: id }, 'no se pudo borrar una versión de QA');
      if (error instanceof AppError && error.code === 'GTM_QUOTA_EXCEEDED') break;
    }
  }
  return { deleted };
}
