/**
 * Un ciclo de QA para un pendiente. Recibe una versión de GTM ya creada (`containerVersionId`), liga el
 * environment y corre el QA de navegador contra ella.
 *
 * QA cruzado entre 2 contenedores: con `input.pairedItem` (el item es la mitad de un contrato de eventos)
 * se liga el environment de AMBAS propiedades y se corre `runPairedQaSuite`, con una sola sesión de
 * navegador, en vez de `browser_run_qa_suite`. Así cada lado recibe su propio preview.
 */
import { gtm_bind_qa_environment } from '../mcp/tools/gtm.tools.js';
import { browser_run_qa_suite } from '../mcp/tools/browser.tools.js';
import { runPairedQaSuite } from '../browser/runner.js';
import { getGtmClient, getProperty, resolveContainerPublicId } from '../gtm/client.js';
import { findConfirmedContractForItem } from '../gtm/contracts.js';
import { getPendingItem, updatePendingItemQaResult } from '../gtm/pending-items.js';
import { classifyFailure, type FailureClassification } from './failure-classifier.js';
import { testedFingerprint } from '../catalog/config-fingerprint.js';
import { AppError } from '../lib/errors.js';
import { saveJsonEvidence } from '../store/evidence.js';
import type { QASuiteResult } from '../browser/types.js';

export interface QaCycleInput {
  propertyAlias: string;
  pendingItemId: string;
  containerVersionId: string;
  /** Número de intento actual, 1-based (ver failure-classifier.ts). */
  attempt: number;
  /** Si se canceló, lo que haya dado el navegador no se guarda: se cerró a mitad de la prueba. */
  signal?: AbortSignal;
  /** Solo si este pendiente es la mitad de un evento cruzado confirmado. */
  pairedItem?: {
    propertyAlias: string;
    pendingItemId: string;
    containerVersionId: string;
  };
}

export interface QaCycleOutcome {
  classification: FailureClassification;
  result: QASuiteResult;
}

/**
 * La entidad del item TIENE que estar en la versión que se va a servir, o el QA no puede probar nada.
 *
 * Un QA contra una versión que no incluye el tag devuelve un `dataLayer` vacío y queda en `in_review`,
 * indistinguible de "el tag está mal", cuando en realidad el cambio nunca se ejecutó. Pasa si la versión
 * servida se creó antes que el tag o si el tag se borró después. `latest` sirve la última versión CREADA,
 * así que se comprueba que contenga el item antes de abrir el navegador.
 */
async function assertEntityPresentInVersion(
  propertyAlias: string,
  containerVersionId: string,
  entityType: string,
  entityId: string,
  entityName: string
): Promise<string | null> {
  const client = getGtmClient();
  const property = await getProperty(propertyAlias);
  const version = await client.getVersion(property, containerVersionId);
  const entities =
    entityType === 'trigger'
      ? (version.trigger ?? []).map((trigger) => ({ id: trigger.triggerId, name: trigger.name }))
      : entityType === 'variable'
        ? (version.variable ?? []).map((variable) => ({ id: variable.variableId, name: variable.name }))
        : (version.tag ?? []).map((tag) => ({ id: tag.tagId, name: tag.name }));

  // El id de GTM es lo único estable: los NOMBRES no son únicos, así que aceptar
  // `entity.name === entityName` como alternativa hacía pasar la guarda cuando la
  // versión tenía OTRO tag con el mismo nombre — justo el falso "no disparó" que
  // esta verificación vino a cerrar. El nombre solo se usa para el mensaje.
  if (!entities.some((entity) => entity.id === entityId)) {
    throw new AppError(
      'VALIDATION_ERROR',
      `El QA no puede correr: la versión ${containerVersionId} de "${propertyAlias}" no contiene ${entityType} "${entityName}" (${entityId}). El environment "latest" sirve la última versión CREADA, así que probar contra esta versión daría un falso negativo con dataLayer vacío. Crea la versión de nuevo desde el workspace que tiene el cambio (o revisa si el ${entityType} se borró) y reintenta.`
    );
  }
  return entityType === 'tag' ? testedFingerprint(version, entityId) : null;
}

/**
 * Versión que el environment `latest` va a servir DE VERDAD: la **última creada**, no la que validamos.
 * Entre la validación y el navegador, otra corrida puede crear una versión nueva y el QA probaría otra
 * cosa (TOCTOU). Se resuelve la última real y se valida ESA: si no contiene la entidad del item,
 * `assertEntityPresentInVersion` falla con el motivo real.
 */
async function resolveVersionToServe(propertyAlias: string, containerVersionId: string): Promise<string> {
  const versions = await getGtmClient().listVersions(await getProperty(propertyAlias));
  return versions.reduce((latest, { containerVersionId: id }) => (id && Number(id) > Number(latest) ? id : latest), containerVersionId);
}

/** Otra persona pudo crear una versión mientras el navegador probaba: el resultado no sería de la que se registró. */
async function assertStillServed(propertyAlias: string, versionId: string): Promise<void> {
  if ((await resolveVersionToServe(propertyAlias, versionId)) !== versionId) {
    throw new AppError('GTM_CONFLICT', `Se creó otra versión en "${propertyAlias}" durante la prueba, así que el resultado no vale. Corre el QA otra vez.`);
  }
}

export async function runQaCycleForItem(input: QaCycleInput): Promise<QaCycleOutcome> {
  const item = await getPendingItem(input.pendingItemId);
  if (!item.qaSpec) {
    throw new AppError('VALIDATION_ERROR', `pending_item "${input.pendingItemId}" no tiene qaSpec registrado`);
  }

  if (!input.pairedItem) {
    // Se valida y se ejecuta contra la versión que `latest` va a servir (no contra
    // la que se creó, que puede haber quedado vieja): ver `resolveVersionToServe`.
    const versionAEjecutar = await resolveVersionToServe(input.propertyAlias, input.containerVersionId);
    const fingerprint = await assertEntityPresentInVersion(
      input.propertyAlias,
      versionAEjecutar,
      item.entityType,
      item.entityId,
      item.entityName
    );
    const { environmentId, authorizationCode } = await gtm_bind_qa_environment(
      input.propertyAlias,
      versionAEjecutar
    );

    const [result] = await browser_run_qa_suite({
      baseUrl: item.qaSpec.baseUrl,
      authorizationCode,
      environmentId,
      // Otro contenedor del sitio no recibe el código de este.
      containerConfigs: { [await resolveContainerPublicId(input.propertyAlias)]: { authorizationCode, environmentId } },
      items: [
        {
          itemId: item.id,
          taggingStyle: item.qaSpec.taggingStyle,
          interactions: item.qaSpec.interactions,
          expectedEvent: item.qaSpec.expectedEvent,
          eventConfig: item.qaSpec.eventConfig,
          networkMatch: item.qaSpec.networkMatch,
          networkMatchAll: item.qaSpec.networkMatchAll,
          expectHits: item.qaSpec.expectHits,
          runs: item.qaSpec.runs,
          validatePayload: item.qaSpec.validatePayload,
        // El contrato por plataforma tiene que viajar al runner: si falta aquí, el item "pasa" ignorando sus
        // expectativas.
        platformExpectations: item.qaSpec.platformExpectations,
        },
      ],
    });

    input.signal?.throwIfAborted();
    await assertStillServed(input.propertyAlias, versionAEjecutar);
    return persistAndClassify(input.pendingItemId, result, input.attempt, fingerprint);
  }

  // --- QA cruzado: this item es la mitad de un contrato confirmado ---
  const pairedItem = await getPendingItem(input.pairedItem.pendingItemId);
  if (!pairedItem.qaSpec) {
    throw new AppError(
      'VALIDATION_ERROR',
      `pending_item pareja "${input.pairedItem.pendingItemId}" no tiene qaSpec registrado`
    );
  }
  const contract = await findConfirmedContractForItem(input.pendingItemId);
  if (!contract) {
    throw new AppError(
      'VALIDATION_ERROR',
      `No se encontró un contrato confirmado para el pending_item "${input.pendingItemId}"`
    );
  }
  if ([item, pairedItem].some((side) => (side.qaSpec?.runs ?? 1) > 1)) {
    throw new AppError('VALIDATION_ERROR', 'La prueba de un evento que usa dos propiedades no admite runs. Registra los pendientes sin ese campo.');
  }
  const isPrimaryEmitter = contract.emitterItemId === input.pendingItemId;
  const emitterProperty = isPrimaryEmitter ? input.propertyAlias : input.pairedItem.propertyAlias;
  const [ownVersionId, partnerVersionId] = await Promise.all([
    resolveVersionToServe(input.propertyAlias, input.containerVersionId),
    resolveVersionToServe(input.pairedItem.propertyAlias, input.pairedItem.containerVersionId),
  ]);
  const emitterVersionId = isPrimaryEmitter ? ownVersionId : partnerVersionId;
  const emitterItem = isPrimaryEmitter ? item : pairedItem;
  const receiverProperty = isPrimaryEmitter ? input.pairedItem.propertyAlias : input.propertyAlias;
  const receiverVersionId = isPrimaryEmitter ? partnerVersionId : ownVersionId;
  const receiverItem = isPrimaryEmitter ? pairedItem : item;

  const [emitterEnv, receiverEnv, emitterPublicId, receiverPublicId] = await Promise.all([
    gtm_bind_qa_environment(emitterProperty, emitterVersionId),
    gtm_bind_qa_environment(receiverProperty, receiverVersionId),
    resolveContainerPublicId(emitterProperty),
    resolveContainerPublicId(receiverProperty),
  ]);

  // La misma garantía que en el camino de un solo item: la versión de cada lado
  // tiene que contener la entidad bajo prueba, o el QA cruzado no prueba nada.
  const [emitterFingerprint, receiverFingerprint] = await Promise.all([
    assertEntityPresentInVersion(
      emitterProperty,
      emitterVersionId,
      emitterItem.entityType,
      emitterItem.entityId,
      emitterItem.entityName
    ),
    assertEntityPresentInVersion(
      receiverProperty,
      receiverVersionId,
      receiverItem.entityType,
      receiverItem.entityId,
      receiverItem.entityName
    ),
  ]);

  const [emitterResult, receiverResult] = await runPairedQaSuite({
    baseUrl: emitterItem.qaSpec!.baseUrl,
    containerConfigs: {
      [emitterPublicId]: emitterEnv,
      [receiverPublicId]: receiverEnv,
    },
    emitter: {
      itemId: emitterItem.id,
      taggingStyle: emitterItem.qaSpec!.taggingStyle,
      interactions: emitterItem.qaSpec!.interactions,
      expectedEvent: emitterItem.qaSpec!.expectedEvent,
      eventConfig: emitterItem.qaSpec!.eventConfig,
      // El QA cruzado valida lo MISMO que el camino de un item: contrato por plataforma, forma del payload y
      // eventos duplicados.
      networkMatch: emitterItem.qaSpec!.networkMatch,
      networkMatchAll: emitterItem.qaSpec!.networkMatchAll,
      expectHits: emitterItem.qaSpec!.expectHits,
      validatePayload: emitterItem.qaSpec!.validatePayload,
      platformExpectations: emitterItem.qaSpec!.platformExpectations,
    },
    receiver: {
      itemId: receiverItem.id,
      taggingStyle: receiverItem.qaSpec!.taggingStyle,
      interactions: receiverItem.qaSpec!.interactions,
      expectedEvent: receiverItem.qaSpec!.expectedEvent,
      // El SDK entrega el evento como `custom.track` y el receptor no lo registra: si espera el mismo
      // evento, se busca con la configuración del emisor.
      eventConfig:
        receiverItem.qaSpec!.eventConfig ??
        (receiverItem.qaSpec!.expectedEvent === emitterItem.qaSpec!.expectedEvent ? emitterItem.qaSpec!.eventConfig : undefined),
      networkMatch: receiverItem.qaSpec!.networkMatch,
      networkMatchAll: receiverItem.qaSpec!.networkMatchAll,
      expectHits: receiverItem.qaSpec!.expectHits,
      validatePayload: receiverItem.qaSpec!.validatePayload,
      platformExpectations: receiverItem.qaSpec!.platformExpectations,
    },
  });

  // Se guardan los dos lados siempre: el item pareja tiene su propio estado. La escritura es
  // compare-and-set, así que no puede pisar un `approved` ya resuelto por otra corrida.
  input.signal?.throwIfAborted();
  await assertStillServed(input.propertyAlias, ownVersionId);
  await assertStillServed(input.pairedItem.propertyAlias, partnerVersionId);
  const otherResult = input.pendingItemId === emitterItem.id ? receiverResult : emitterResult;
  const fingerprintOf = (itemId: string) => (itemId === emitterItem.id ? emitterFingerprint : receiverFingerprint);
  await persistAndClassify(otherResult.itemId, otherResult, input.attempt, fingerprintOf(otherResult.itemId));

  const primaryResult = input.pendingItemId === emitterItem.id ? emitterResult : receiverResult;
  return persistAndClassify(input.pendingItemId, primaryResult, input.attempt, fingerprintOf(input.pendingItemId));
}

async function persistAndClassify(
  pendingItemId: string,
  result: QASuiteResult,
  attempt: number,
  fingerprint: string | null
): Promise<QaCycleOutcome> {
  const classification = classifyFailure(result, attempt);
  // 'external_block' (CAPTCHA/detección de bot, ver failure-classifier.ts)
  // es la única categoría que no mapea 1:1 a `classification.action` — la
  // automatización nunca pudo determinar el resultado, así que no es un
  // 'in_review' genérico (config a corregir) sino 'manual_required' (un
  // humano tiene que confirmarlo, no hay nada que "arreglar" en el tag).
  const qaStatus =
    classification.action === 'retry'
      ? 'pending'
      : ['external_block', 'preview_not_served', 'unattributable'].includes(classification.category ?? '')
        ? 'manual_required'
        : classification.action;
  // `result.error` es el mensaje crudo de Playwright y no se muestra tal cual. `classification.reason` es la
  // explicación en palabras simples; se guarda junto al resultado crudo, para no perder el detalle técnico.
  const summary = {
    passed: result.passed,
    reason: classification.reason,
    category: classification.category,
    error: result.error?.slice(0, 600) ?? null,
    expectedEvent: result.expectedEvent,
    hitCount: result.hitCount ?? null,
    platforms: [...new Set((result.tracking?.hits ?? []).map((hit) => hit.platform))],
    attempt,
    testedAt: new Date().toISOString(),
    evidenceFile: saveJsonEvidence(`qa-${pendingItemId}`, result),
  };
  await updatePendingItemQaResult(pendingItemId, qaStatus, summary, fingerprint);
  return { classification, result };
}
