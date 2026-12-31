/**
 * Environments de la API de GTM, el mecanismo del QA de navegador. `gtm_bind_qa_environment` usa el
 * environment estándar `latest` en solo lectura.
 *
 * No se crea uno propio porque crearlo o reautorizarlo exige permiso Publish, que el plugin no usa para environments (ver
 * SECURITY.md). `latest` ya existe en todo contenedor, trae su `authorizationCode` y **sirve la última
 * versión CREADA**, no la publicada: justo la que el ciclo de QA acaba de crear.
 *
 * El nombre de un environment puede no coincidir con el workspace que sirve, así que nunca se elige por
 * nombre. Que la versión CONTENGA el tag del item lo comprueba `assertEntityPresentInVersion`
 * (qa/run-qa-cycle.ts), para evitar un falso "dataLayer vacío".
 */
import type { GtmClient, GtmPropertyRecord } from './client.js';
import { setQaEnvironment } from './client.js';
import { AppError } from '../lib/errors.js';

export interface QaEnvironmentBinding {
  environmentId: string;
  authorizationCode: string;
}

export async function bindQaEnvironment(
  client: GtmClient,
  property: GtmPropertyRecord,
  containerVersionId: string
): Promise<QaEnvironmentBinding> {
  const environments = await client.listEnvironments(property);
  const latest = environments.find((environment) => environment.type === 'latest');

  if (!latest?.environmentId || !latest.authorizationCode) {
    throw new AppError(
      'GTM_API_ERROR',
      `"${property.alias}" no expone el environment "latest", así que no se pudo probar la versión ${containerVersionId}. Comprueba los permisos de la cuenta conectada en ese contenedor y repite la prueba.`
    );
  }

  // Solo queda como registro: el environment lo resuelve siempre esta
  // función en vivo, nunca `property.qaEnvironmentId`.
  if (property.qaEnvironmentId !== latest.environmentId) {
    await setQaEnvironment(property.alias, latest.environmentId);
  }

  return { environmentId: latest.environmentId, authorizationCode: latest.authorizationCode };
}
