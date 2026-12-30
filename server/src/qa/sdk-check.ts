/** Prueba propia del tag del SDK: es la que lo habilita para una versión. */
import { withCancellableBrowser } from '../browser/cancellable.js';
import { checkSdkInBrowser, type SdkBrowserCheck } from '../browser/sdk-check.js';
import { testedFingerprint } from '../catalog/config-fingerprint.js';
import { requirePublishedSdk } from '../config/sdk-release.js';
import { getGtmClient, getProperty, resolveContainerPublicId, setSdkCheck } from '../gtm/client.js';
import { bindQaEnvironment } from '../gtm/environments.js';
import { readSdkInstallation } from '../gtm/tracking-sdk-install.js';
import { QA_VERSION_PREFIX } from '../gtm/versions.js';
import { AppError } from '../lib/errors.js';
import type { Operation } from '../lib/operation.js';
import { withPropertyLock } from '../lib/process-lock.js';
import { gtm_create_version } from '../mcp/tools/gtm-versions.tools.js';
import { assertStillServed } from './run-qa-cycle.js';

export async function checkTrackingSdk(
  propertyAlias: string,
  target: { workspaceId: string } | 'published',
  { signal, progress }: Operation = {}
): Promise<SdkBrowserCheck> {
  const property = await getProperty(propertyAlias);
  if (!property.baseUrl)
    throw new AppError(
      'VALIDATION_ERROR',
      `"${propertyAlias}" no tiene la dirección del sitio. Agrégala antes de comprobar el SDK.`
    );
  const baseUrl = property.baseUrl;
  const expected = await requirePublishedSdk();
  if (target === 'published') {
    return withCancellableBrowser('validation', signal, () => {
      progress?.(0, 1, 'Comprobando el SDK en el sitio');
      return checkSdkInBrowser({ baseUrl, expected }, { signal });
    });
  }

  const check = async (): Promise<SdkBrowserCheck> => {
    signal?.throwIfAborted();
    progress?.(0, 2, 'Creando la versión de prueba');
    const client = getGtmClient();
    const { containerVersionId } = await gtm_create_version(
      propertyAlias,
      target.workspaceId,
      `${QA_VERSION_PREFIX}${Date.now()}`
    );
    const version = await client.getVersion(property, containerVersionId);
    const { tagId, state } = readSdkInstallation(version.tag ?? []);
    if (!tagId || state !== 'current')
      throw new AppError(
        'VALIDATION_ERROR',
        'El workspace no tiene activa la versión actual del SDK. Instálalo o actualízalo antes de comprobarlo.'
      );
    const environment = {
      ...(await bindQaEnvironment(client, property, containerVersionId)),
      containerPublicId: await resolveContainerPublicId(propertyAlias),
    };
    const result = await withCancellableBrowser('qa', signal, () => {
      progress?.(1, 2, 'Comprobando el SDK en el sitio');
      return checkSdkInBrowser({ baseUrl, expected, environment }, { signal });
    });
    await assertStillServed(propertyAlias, containerVersionId);
    setSdkCheck(propertyAlias, {
      passed: result.passed,
      sdkVersion: expected.version,
      tagFingerprint: testedFingerprint(version, tagId)!,
      checkedAt: new Date().toISOString(),
      detail: result.detail,
    });
    return result;
  };
  return withPropertyLock(propertyAlias, check, { signal });
}
