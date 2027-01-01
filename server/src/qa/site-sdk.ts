/** El SDK del plugin es opcional: antes de instalarlo se mira si el sitio ya trae uno y lo decide la persona. */
import { withCancellableBrowser } from '../browser/cancellable.js';
import { detectSiteSdk, type SiteSdk } from '../browser/site-sdk.js';
import { readLiveVersion } from '../catalog/published.js';
import { sdkRelease } from '../config/sdk-release.js';
import { getGtmClient, getProperty } from '../gtm/client.js';
import { getSdkRoleBlockReason } from '../gtm/tracking-sdk-hub.js';
import { installTrackingSdk, readSdkInstallation, type SdkChange } from '../gtm/tracking-sdk-install.js';
import { isSdkInstallTag } from '../gtm/tagging-style.js';
import { containerLabel, dialogText } from '../lib/dialog.js';
import { AppError } from '../lib/errors.js';
import type { Operation } from '../lib/operation.js';
import type { Question } from '../mcp/ask.js';

export interface SiteSdkReport {
  site: SiteSdk | null;
  /** Por qué no se pudo mirar el sitio. */
  siteNotChecked: string | null;
}

export async function lookForSiteSdk(
  propertyAlias: string,
  { signal, progress }: Operation = {}
): Promise<SiteSdkReport> {
  const { baseUrl } = await getProperty(propertyAlias);
  if (!baseUrl) return { site: null, siteNotChecked: 'Falta la dirección del sitio.' };
  progress?.(0, 1, 'Buscando un SDK en el sitio');
  try {
    return {
      site: await withCancellableBrowser('validation', signal, () => detectSiteSdk(baseUrl, { signal })),
      siteNotChecked: null,
    };
  } catch (error) {
    signal?.throwIfAborted();
    return { site: null, siteNotChecked: error instanceof AppError ? error.message : 'No se pudo abrir el sitio.' };
  }
}

export async function installTrackingSdkWithConsent(
  propertyAlias: string,
  workspaceId: string,
  { ask, operation }: { ask: (question: Question) => Promise<unknown>; operation?: Operation }
): Promise<SdkChange> {
  const property = await getProperty(propertyAlias);
  const [blocked, tags] = await Promise.all([
    getSdkRoleBlockReason(propertyAlias),
    getGtmClient().listTags(property, workspaceId),
  ]);
  // Si no corresponde o ya hay un tag, `installTrackingSdk` lo resuelve sin escribir: no hay nada que preguntar.
  if (blocked || tags.some(isSdkInstallTag)) return installTrackingSdk(propertyAlias, workspaceId);

  const live = await readLiveVersion(propertyAlias);
  const isPublished = readSdkInstallation(live?.tag ?? []).state !== 'missing';
  const { site, siteNotChecked } = isPublished
    ? { site: null, siteNotChecked: null }
    : await lookForSiteSdk(propertyAlias, operation);
  if (site?.state === 'same-sdk') {
    throw new AppError(
      'VALIDATION_ERROR',
      `No se instaló: el sitio ya carga este SDK${site.version ? `, versión ${site.version},` : ''} por su cuenta${site.url ? `, desde ${site.url}` : ''}. Los eventos pueden usarlo sin instalar otro.`
    );
  }
  if (site?.state === 'name-taken') {
    throw new AppError(
      'VALIDATION_ERROR',
      'No se instaló: el sitio ya usa «window.tracker» para otra herramienta y el SDK chocaría con ella. Mide con los eventos que envía el sitio o con tags nativos.'
    );
  }
  // Con el SDK publicado no se mira el sitio: no se puede afirmar qué carga.
  const found = isPublished
    ? 'La versión publicada ya lo carga; este cambio lo vuelve a agregar en el workspace.'
    : siteNotChecked
      ? `No se pudo revisar si el sitio ya tiene uno: ${siteNotChecked}`
      : 'No se encontró este SDK en la página de inicio del sitio.';
  await ask({
    message: [
      '¿Instalar el SDK del plugin en esta propiedad?',
      '',
      `Propiedad: ${dialogText(propertyAlias, 80)} (${containerLabel(property)})`,
      `Se agregará un tag que carga el SDK del plugin, versión ${sdkRelease().version}, desde jsDelivr.`,
      found,
      '',
      'Es opcional: si ya tienes un SDK propio o prefieres tags nativos, no lo confirmes. El sitio no cambia hasta que publiques.',
    ].join('\n'),
  });
  return installTrackingSdk(propertyAlias, workspaceId);
}
