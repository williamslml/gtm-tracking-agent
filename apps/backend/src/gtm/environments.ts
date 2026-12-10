/**
 * Manejo del recurso Environments de la API de GTM — el mecanismo real de QA de
 * navegador (ver ARCHITECTURE.md, "QA automatizado: el mecanismo real de
 * Preview vía Environments"). Aquí vive `gtm_bind_qa_environment`: reusa el
 * environment estándar `latest` del contenedor en modo solo-lectura.
 *
 * Por qué no se crea un environment propio: crear (o reautorizar) un
 * environment exige permiso Publish en GTM, y la credencial del agente está a
 * propósito por debajo de Publish (ver SECURITY.md). El environment `latest` ya
 * existe en todo contenedor, trae su `authorizationCode` y **sirve la última
 * versión CREADA** (no la publicada) — que es exactamente la versión que el
 * ciclo de QA acaba de crear con `gtm_create_version`.
 *
 * Ese "última versión CREADA" se verificó contra GTM el 2026-09-18 (contenedor
 * `100000001`): el `live` servía la versión 23 (tags 3 y 18) mientras que el
 * `latest` servía la 24 (tags 3, 18 y 44, creada un instante antes por el
 * ciclo). Ojo con el nombre del environment: puede no coincidir con el
 * workspace que sirve (había uno llamado "Preview Environment 35 …" con
 * `workspaceId: "38"`), así que nunca se elige un environment de workspace por
 * nombre; el flujo usa `latest` y crea la versión desde el workspace del item.
 * La verificación de que la versión CONTENGA el tag del item vive en
 * `assertEntityPresentInVersion` (qa/run-qa-cycle.ts), que es lo que evita el
 * falso "dataLayer vacío" cuando la versión servida no incluye el cambio.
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
      `"${property.alias}" no expone el environment "latest" con authorizationCode para el QA de la versión ${containerVersionId}: crear uno propio requeriría permiso Publish en GTM, que la credencial del agente no tiene a propósito`
    );
  }

  // Solo se persiste para auditoría/observabilidad - el environment lo
  // resuelve siempre esta función en vivo, nunca `property.qaEnvironmentId`.
  if (property.qaEnvironmentId !== latest.environmentId) {
    await setQaEnvironment(property.alias, latest.environmentId);
  }

  return { environmentId: latest.environmentId, authorizationCode: latest.authorizationCode };
}
