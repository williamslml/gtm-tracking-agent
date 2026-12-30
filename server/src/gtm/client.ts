/**
 * Acceso a Google Tag Manager con la conexión de Stape de la persona. Todo pasa por
 * `stape/gateway.ts`, que aplica la lista permitida: ninguna llamada puede publicar,
 * eliminar contenedores ni gestionar usuarios (docs/SECURITY.md).
 */
import { dialogText } from '../lib/dialog.js';
import { AppError } from '../lib/errors.js';
import { createStapeTagmanager } from '../stape/tagmanager-facade.js';
import { GtmClient, type GtmPropertyRecord } from './gtm-client.js';
import { getProperty } from './property-registry.js';

export { type GtmPropertyRecord, GtmClient } from './gtm-client.js';
export * from './property-registry.js';

export function getGtmClient(): GtmClient {
  return new GtmClient(createStapeTagmanager());
}

/** `publicId` real del contenedor (`GTM-XXXXXXX`), leído de GTM. */
export async function resolveContainerPublicId(propertyAlias: string): Promise<string> {
  const property = await getProperty(propertyAlias);
  const containers = await getGtmClient().listContainers(property.accountId);
  const match = containers.find((container) => container.containerId === property.containerId);
  if (!match) {
    throw new AppError(
      'GTM_NOT_FOUND',
      `Tu cuenta de Google no ve el contenedor de "${propertyAlias}". Revisa sus permisos en Tag Manager.`
    );
  }
  return match.publicId;
}

/** Los diálogos muestran el contenedor que dice la nota y GTM usa el ID interno: tienen que ser el mismo. */
export async function assertNotedContainer(property: GtmPropertyRecord): Promise<void> {
  const noted = property.containerPublicId?.trim();
  if (!noted) return;
  const actual = await resolveContainerPublicId(property.alias);
  if (actual.toUpperCase() === noted.toUpperCase()) return;
  throw new AppError(
    'VALIDATION_ERROR',
    `En la nota de contenedores, "${property.alias}" dice ${dialogText(noted)}, pero su ID interno ${property.containerId} es de ${actual}. No se hizo nada: corrige en containers.md el que esté mal e inténtalo nuevamente.`
  );
}
