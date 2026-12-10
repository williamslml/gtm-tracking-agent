/**
 * Orquestación testable de un ciclo de QA para un pending_item — la parte
 * que vale la pena probar sin el runtime de Inngest encima (mismo criterio
 * que gtm.tools.ts: la lógica de negocio vive en una función plana, el
 * framework (`src/qa/inngest-functions.ts`) es una capa delgada arriba).
 *
 * Asume que ya existe una versión real de GTM (`containerVersionId`) — la
 * creación/limpieza de versiones de QA es de Fase 5 (`gtm_create_version`,
 * `gtm_delete_version`); este ciclo solo liga el environment y corre el QA
 * de navegador contra la versión que le pasan.
 *
 * QA cruzado entre 2 contenedores (ARCHITECTURE.md 12.3/12.5, gap real
 * encontrado y cerrado en esta fase): si `input.pairedItem` está presente
 * (lo arma `src/qa/routes.ts` cuando el item es la mitad de un
 * `event_contracts` CONFIRMADO), se liga el environment de AMBAS
 * propiedades y se corre `runPairedQaSuite` (sesión de navegador
 * compartida) en vez de `browser_run_qa_suite` — así el lado que no
 * disparó la corrida también recibe su propio preview real, no solo un
 * ruteo correcto. Sin `pairedItem`, comportamiento idéntico a siempre.
 */
import { gtm_bind_qa_environment } from '../mcp/tools/gtm.tools.js';
import { browser_run_qa_suite } from '../mcp/tools/browser.tools.js';
import { runPairedQaSuite } from '../browser/runner.js';
import { getGtmClientForCredential, getProperty, resolveContainerPublicId } from '../gtm/client.js';
import { findConfirmedContractForItem } from '../gtm/contracts.js';
import { getPendingItem, updatePendingItemQaResult } from '../gtm/pending-items.js';
import { classifyFailure, type FailureClassification } from './failure-classifier.js';
import { AppError } from '../lib/errors.js';
import type { QASuiteResult } from '../browser/types.js';

export interface QaCycleInput {
  propertyAlias: string;
  pendingItemId: string;
  containerVersionId: string;
  /** Número de intento actual, 1-based (ver failure-classifier.ts). */
  attempt: number;
  /** Presente solo si este item es la mitad de un event_contracts CONFIRMADO — ver src/qa/routes.ts. */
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
 * La entidad del item TIENE que estar en la versión que se va a servir, o el QA
 * no puede probar nada.
 *
 * Por qué existe esta guarda (hallazgo real, 2026-09-18): un QA que corre
 * contra una versión que no incluye el tag del item devuelve `dataLayer` vacío
 * y queda en `in_review` — indistinguible de "el tag está mal", cuando en
 * realidad el cambio nunca se ejecutó porque la versión servida era otra (la
 * última creada antes de que el tag existiera, o el tag se borró después de
 * crear la versión). El environment `latest` sirve la última versión CREADA
 * (verificado contra GTM: sirvió la 24 con el tag y no la 23 publicada), así
 * que la garantía que faltaba no es el environment sino que la versión
 * contenga el item — y eso se chequea antes de abrir el navegador.
 */
async function assertEntityPresentInVersion(
  propertyAlias: string,
  containerVersionId: string,
  entityType: string,
  entityId: string,
  entityName: string
): Promise<void> {
  const client = getGtmClientForCredential();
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
  // esta verificación vino a cerrar. El nombre sólo se usa para el mensaje.
  if (!entities.some((entity) => entity.id === entityId)) {
    throw new AppError(
      'VALIDATION_ERROR',
      `El QA no puede correr: la versión ${containerVersionId} de "${propertyAlias}" no contiene ${entityType} "${entityName}" (${entityId}). El environment "latest" sirve la última versión CREADA, así que probar contra esta versión daría un falso negativo con dataLayer vacío. Crea la versión de nuevo desde el workspace que tiene el cambio (o revisa si el ${entityType} se borró) y reintenta.`
    );
  }
}

/**
 * Versión que el environment `latest` va a servir DE VERDAD.
 *
 * `latest` sirve la **última versión creada**, no la que validamos (ver
 * ARCHITECTURE.md 7.2). Entre la validación y el navegador, otra corrida puede
 * crear una versión nueva, así que el QA probaría otra cosa (TOCTOU, auditoría
 * 2026-09-19). Se resuelve la última real y se valida/ejecuta ESA: si no contiene
 * la entidad del item, `assertEntityPresentInVersion` falla con el motivo real en
 * vez de aprobar algo distinto de lo que se pidió verificar.
 */
async function resolveVersionToServe(propertyAlias: string, containerVersionId: string): Promise<string> {
  try {
    const client = getGtmClientForCredential();
    const property = await getProperty(propertyAlias);
    const versions = await client.listVersions(property);
    const ultima = versions
      .map((version) => String(version.containerVersionId ?? ''))
      .filter(Boolean)
      .sort((a, b) => Number(b) - Number(a))[0];
    return ultima && ultima !== containerVersionId ? ultima : containerVersionId;
  } catch {
    // Si no se pudo averiguar, se sigue con la validada: no se rompe el QA por esto.
    return containerVersionId;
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
    await assertEntityPresentInVersion(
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
        // El contrato por plataforma tiene que viajar al runner: si falta acá, el
        // item "pasa" ignorando sus expectativas (bug real detectado el 2026-09-19
        // con la prueba negativa: un parámetro cambiado seguía aprobando).
        platformExpectations: item.qaSpec.platformExpectations,
        },
      ],
    });

    return persistAndClassify(input.pendingItemId, result, input.attempt);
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
  const isPrimaryEmitter = contract.emitterItemId === input.pendingItemId;
  const emitterProperty = isPrimaryEmitter ? input.propertyAlias : input.pairedItem.propertyAlias;
  const emitterVersionId = isPrimaryEmitter ? input.containerVersionId : input.pairedItem.containerVersionId;
  const emitterItem = isPrimaryEmitter ? item : pairedItem;
  const receiverProperty = isPrimaryEmitter ? input.pairedItem.propertyAlias : input.propertyAlias;
  const receiverVersionId = isPrimaryEmitter ? input.pairedItem.containerVersionId : input.containerVersionId;
  const receiverItem = isPrimaryEmitter ? pairedItem : item;

  const [emitterEnv, receiverEnv, emitterPublicId, receiverPublicId] = await Promise.all([
    gtm_bind_qa_environment(emitterProperty, emitterVersionId),
    gtm_bind_qa_environment(receiverProperty, receiverVersionId),
    resolveContainerPublicId(emitterProperty),
    resolveContainerPublicId(receiverProperty),
  ]);

  // La misma garantía que en el camino de un solo item: la versión de cada lado
  // tiene que contener la entidad bajo prueba, o el QA cruzado no prueba nada.
  await Promise.all([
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
      // El QA cruzado valida lo MISMO que el camino de un item: sin esto, un
      // contrato por plataforma incumplido, un payload con la forma equivocada o
      // un evento duplicado pasaban como aprobados (auditoría 2026-09-19).
      networkMatch: emitterItem.qaSpec!.networkMatch,
      networkMatchAll: emitterItem.qaSpec!.networkMatchAll,
      expectHits: emitterItem.qaSpec!.expectHits,
      runs: emitterItem.qaSpec!.runs,
      validatePayload: emitterItem.qaSpec!.validatePayload,
      platformExpectations: emitterItem.qaSpec!.platformExpectations,
    },
    receiver: {
      itemId: receiverItem.id,
      taggingStyle: receiverItem.qaSpec!.taggingStyle,
      interactions: receiverItem.qaSpec!.interactions,
      expectedEvent: receiverItem.qaSpec!.expectedEvent,
      eventConfig: receiverItem.qaSpec!.eventConfig,
      networkMatch: receiverItem.qaSpec!.networkMatch,
      networkMatchAll: receiverItem.qaSpec!.networkMatchAll,
      expectHits: receiverItem.qaSpec!.expectHits,
      runs: receiverItem.qaSpec!.runs,
      validatePayload: receiverItem.qaSpec!.validatePayload,
      platformExpectations: receiverItem.qaSpec!.platformExpectations,
    },
  });

  // Persistir los dos lados siempre — el que no es `input.pendingItemId`
  // solo se guarda como evidencia, su clasificación no maneja el retry de
  // Inngest de ESTA invocación (esa la maneja el item que sí disparó esta
  // función; el otro tiene su propia invocación si alguien corre QA desde
  // su propia propiedad).
  // Los dos lados se clasifican (el item pareja tiene su propio estado y el email
  // de "listo para aprobar" depende de que ninguno quede `pending`), pero el
  // update es compare-and-set: no puede pisar un `approved` ya resuelto por otra
  // corrida (auditoría 2026-09-19).
  const otherResult = input.pendingItemId === emitterItem.id ? receiverResult : emitterResult;
  await persistAndClassify(otherResult.itemId, otherResult, input.attempt);

  const primaryResult = input.pendingItemId === emitterItem.id ? emitterResult : receiverResult;
  return persistAndClassify(input.pendingItemId, primaryResult, input.attempt);
}

async function persistAndClassify(
  pendingItemId: string,
  result: QASuiteResult,
  attempt: number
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
      : classification.category === 'external_block'
        ? 'manual_required'
        : classification.action;
  // `result.error` es el mensaje crudo de Playwright — nunca se muestra tal
  // cual en la UI (ver REQUIREMENTS.md "③", "explicación en lenguaje simple
  // de por qué no se pudo auto-arreglar"). `classification.reason` es esa
  // explicación; se guarda junto al resultado crudo, no en su lugar, para no
  // perder el detalle técnico si hace falta depurar.
  await updatePendingItemQaResult(pendingItemId, qaStatus, { ...result, reason: classification.reason });
  return { classification, result };
}
