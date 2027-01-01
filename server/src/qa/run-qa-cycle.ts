/**
 * Un ciclo de QA para un pendiente. Recibe una versión de GTM ya creada (`containerVersionId`), liga el
 * environment y corre el QA de navegador contra ella.
 *
 * QA cruzado entre 2 contenedores: con `input.pairedItem` (el item es la mitad de un contrato de eventos)
 * se liga el environment de AMBAS propiedades y se corre `runPairedQaSuite`, con una sola sesión de
 * navegador, en vez de correr cada lado por separado. Así cada lado recibe su propio preview.
 */
import { gtm_bind_qa_environment } from '../mcp/tools/gtm.tools.js';
import { browser_run_qa_suite } from '../mcp/tools/browser.tools.js';
import { runPairedQaSuite } from '../browser/runner.js';
import type { QaEvidenceResult, QaItemSetup } from '../browser/qa-evidence.js';
import { getGtmClient, getProperty, resolveContainerPublicId } from '../gtm/client.js';
import { findConfirmedContractForItem } from '../gtm/contracts.js';
import { getPendingItem, updatePendingItemQaResult } from '../gtm/pending-items.js';
import { buildEvidence } from './evidence.js';
import type { TestEvidence } from './evidence-types.js';
import { classifyFailure, type FailureCategory, type FailureClassification } from './failure-classifier.js';
import { testedFingerprint } from '../catalog/config-fingerprint.js';
import { AppError } from '../lib/errors.js';
import { cleanResult, cleanValue } from './clean-value.js';
import { saveJsonEvidence } from '../store/evidence.js';
import type { QaSuiteItem, QASuiteResult } from '../browser/types.js';
import type { PendingItem } from '../store/state.js';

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
  /** El constructor, ya aprobado y sin publicar, que crea el evento que este pendiente recibe. */
  source?: {
    propertyAlias: string;
    pendingItemId: string;
    containerVersionId: string;
  };
  /** El constructor que crea el evento y no se pudo cargar: no está publicado ni aprobado. */
  waitingFor?: string;
  /** Lo que ya se leyó de GTM en esta corrida. */
  reads?: QaReads;
}

/** Lecturas de GTM que se repetirían en cada pendiente y cada intento. Un fallo no se guarda. */
export interface QaReads {
  versions: Map<string, Promise<Awaited<ReturnType<ReturnType<typeof getGtmClient>['getVersion']>>>>;
  environments: Map<string, ReturnType<typeof gtm_bind_qa_environment>>;
  /** La última versión de cada propiedad, según la comprobación más reciente. */
  served: Map<string, string>;
}
export const createQaReads = (): QaReads => ({ versions: new Map(), environments: new Map(), served: new Map() });

function once<T>(saved: Map<string, Promise<T>>, key: string, read: () => Promise<T>): Promise<T> {
  const found = saved.get(key);
  if (found) return found;
  const reading = read();
  saved.set(key, reading);
  reading.catch(() => saved.delete(key));
  return reading;
}

const bindOnce = (reads: QaReads, alias: string, versionId: string) =>
  once(reads.environments, `${alias}\u0000${versionId}`, () => gtm_bind_qa_environment(alias, versionId));

export interface QaCycleOutcome {
  classification: FailureClassification;
  result: QASuiteResult;
  /** El resultado del otro lado de un evento cruzado. */
  partner?: FailureClassification;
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
  reads: QaReads,
  propertyAlias: string,
  containerVersionId: string,
  entityType: string,
  entityId: string,
  entityName: string
): Promise<string | null> {
  // Una versión creada no cambia: basta con leerla una vez.
  const version = await once(reads.versions, `${propertyAlias}\u0000${containerVersionId}`, async () =>
    getGtmClient().getVersion(await getProperty(propertyAlias), containerVersionId)
  );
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
  return versions.reduce(
    (latest, { containerVersionId: id }) => (id && Number(id) > Number(latest) ? id : latest),
    containerVersionId
  );
}

/** La que se comprobó al terminar la prueba anterior sirve para empezar esta: al terminar se vuelve a comprobar. */
async function servedVersion(reads: QaReads, propertyAlias: string, containerVersionId: string): Promise<string> {
  const known = reads.served.get(propertyAlias);
  if (known && Number(known) >= Number(containerVersionId)) return known;
  const versionId = await resolveVersionToServe(propertyAlias, containerVersionId);
  reads.served.set(propertyAlias, versionId);
  return versionId;
}

/** Otra persona pudo crear una versión mientras el navegador probaba: el resultado no sería de la que se registró. */
export async function assertStillServed(propertyAlias: string, versionId: string, reads?: QaReads): Promise<void> {
  const now = await resolveVersionToServe(propertyAlias, versionId);
  reads?.served.set(propertyAlias, now);
  if (now !== versionId) {
    throw new AppError(
      'GTM_CONFLICT',
      `Se creó otra versión en "${propertyAlias}" durante la prueba, así que el resultado no vale. Corre el QA otra vez.`
    );
  }
}

export async function runQaCycleForItem(input: QaCycleInput): Promise<QaCycleOutcome> {
  const reads = input.reads ?? createQaReads();
  const item = await getPendingItem(input.pendingItemId);
  if (!item.qaSpec) {
    throw new AppError(
      'VALIDATION_ERROR',
      `"${item.entityName}" no tiene una prueba registrada. Regístrala con gtm_register_pending_item y vuelve a probar.`
    );
  }

  if (!input.pairedItem) {
    // Se valida y se ejecuta contra la versión que `latest` va a servir (no contra
    // la que se creó, que puede haber quedado vieja): ver `resolveVersionToServe`.
    const versionAEjecutar = await servedVersion(reads, input.propertyAlias, input.containerVersionId);
    const fingerprint = await assertEntityPresentInVersion(
      reads,
      input.propertyAlias,
      versionAEjecutar,
      item.entityType,
      item.entityId,
      item.entityName
    );
    const { environmentId, authorizationCode } = await bindOnce(reads, input.propertyAlias, versionAEjecutar);
    const builder = input.source ? await loadSource(input.source, reads) : null;

    const [result] = await browser_run_qa_suite({
      baseUrl: item.qaSpec.baseUrl,
      authorizationCode,
      environmentId,
      // Otro contenedor del sitio no recibe el código de este.
      containerConfigs: {
        [await resolveContainerPublicId(input.propertyAlias)]: { authorizationCode, environmentId },
        ...(builder ? { [builder.publicId]: builder.environment } : {}),
      },
      items: [builder ? receiving(item, builder.item) : suiteItem(item)],
    });

    input.signal?.throwIfAborted();
    await assertStillServed(input.propertyAlias, versionAEjecutar, reads);
    if (input.source) await assertStillServed(input.source.propertyAlias, builder!.versionId, reads);
    return persistAndClassify(item, result, input.attempt, fingerprint, input);
  }

  // --- QA cruzado: this item es la mitad de un contrato confirmado ---
  const pairedItem = await getPendingItem(input.pairedItem.pendingItemId);
  if (!pairedItem.qaSpec) {
    throw new AppError(
      'VALIDATION_ERROR',
      `"${pairedItem.entityName}" no tiene una prueba registrada. Regístrala con gtm_register_pending_item y vuelve a probar.`
    );
  }
  const contract = await findConfirmedContractForItem(input.pendingItemId);
  if (!contract) {
    throw new AppError(
      'VALIDATION_ERROR',
      `No está confirmado qué propiedad crea el evento de "${item.entityName}" y cuál lo recibe. Regístralo con gtm_record_event_contract y vuelve a probar.`
    );
  }
  if ([item, pairedItem].some((side) => (side.qaSpec?.runs ?? 1) > 1)) {
    throw new AppError(
      'VALIDATION_ERROR',
      'La prueba de un evento que usa dos propiedades no admite runs. Registra los pendientes sin ese campo.'
    );
  }
  const isPrimaryEmitter = contract.emitterItemId === input.pendingItemId;
  const emitterProperty = isPrimaryEmitter ? input.propertyAlias : input.pairedItem.propertyAlias;
  const [ownVersionId, partnerVersionId] = await Promise.all([
    servedVersion(reads, input.propertyAlias, input.containerVersionId),
    servedVersion(reads, input.pairedItem.propertyAlias, input.pairedItem.containerVersionId),
  ]);
  const emitterVersionId = isPrimaryEmitter ? ownVersionId : partnerVersionId;
  const emitterItem = isPrimaryEmitter ? item : pairedItem;
  const receiverProperty = isPrimaryEmitter ? input.pairedItem.propertyAlias : input.propertyAlias;
  const receiverVersionId = isPrimaryEmitter ? partnerVersionId : ownVersionId;
  const receiverItem = isPrimaryEmitter ? pairedItem : item;

  const [emitterEnv, receiverEnv, emitterPublicId, receiverPublicId] = await Promise.all([
    bindOnce(reads, emitterProperty, emitterVersionId),
    bindOnce(reads, receiverProperty, receiverVersionId),
    resolveContainerPublicId(emitterProperty),
    resolveContainerPublicId(receiverProperty),
  ]);

  // La misma garantía que en el camino de un solo item: la versión de cada lado
  // tiene que contener la entidad bajo prueba, o el QA cruzado no prueba nada.
  const [emitterFingerprint, receiverFingerprint] = await Promise.all([
    assertEntityPresentInVersion(
      reads,
      emitterProperty,
      emitterVersionId,
      emitterItem.entityType,
      emitterItem.entityId,
      emitterItem.entityName
    ),
    assertEntityPresentInVersion(
      reads,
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
    emitter: suiteItem(emitterItem),
    // El SDK entrega el evento como `custom.track` y el receptor no lo registra: si espera el mismo
    // evento, se busca con la configuración del emisor.
    receiver: suiteItem(
      receiverItem,
      receiverItem.qaSpec!.eventConfig ??
        (receiverItem.qaSpec!.expectedEvent === emitterItem.qaSpec!.expectedEvent
          ? emitterItem.qaSpec!.eventConfig
          : undefined)
    ),
  });

  // Se guardan los dos lados siempre: el item pareja tiene su propio estado.
  input.signal?.throwIfAborted();
  await assertStillServed(input.propertyAlias, ownVersionId, reads);
  await assertStillServed(input.pairedItem.propertyAlias, partnerVersionId, reads);
  const otherResult = input.pendingItemId === emitterItem.id ? receiverResult : emitterResult;
  const fingerprintOf = (itemId: string) => (itemId === emitterItem.id ? emitterFingerprint : receiverFingerprint);
  const other = input.pendingItemId === emitterItem.id ? receiverItem : emitterItem;
  const partner = await persistAndClassify(other, otherResult, input.attempt, fingerprintOf(other.id));

  const primaryResult = input.pendingItemId === emitterItem.id ? emitterResult : receiverResult;
  const own = await persistAndClassify(item, primaryResult, input.attempt, fingerprintOf(input.pendingItemId));
  return { ...own, partner: partner.classification };
}

/** El environment del constructor, con la misma comprobación de contenido que el del pendiente. */
async function loadSource(source: NonNullable<QaCycleInput['source']>, reads: QaReads) {
  const item = await getPendingItem(source.pendingItemId);
  const versionId = await servedVersion(reads, source.propertyAlias, source.containerVersionId);
  if (
    (await assertEntityPresentInVersion(
      reads,
      source.propertyAlias,
      versionId,
      item.entityType,
      item.entityId,
      item.entityName
    )) !== item.approvedFingerprint
  ) {
    throw new AppError(
      'GTM_CONFLICT',
      `"${item.entityName}" de "${source.propertyAlias}" cambió después de su prueba. Pruébalo otra vez y repite esta.`
    );
  }
  const environment = await bindOnce(reads, source.propertyAlias, versionId);
  return { item, versionId, environment, publicId: await resolveContainerPublicId(source.propertyAlias) };
}

/** El receptor reacciona a la acción del constructor: lo que no define, lo toma de la prueba de este. */
function receiving(item: PendingItem, builder: PendingItem): QaSuiteItem & QaItemSetup {
  const own = suiteItem(item);
  const source = suiteItem(builder);
  return {
    ...own,
    interactions: own.interactions.length > 0 ? own.interactions : source.interactions,
    ...(own.eventConfig ? {} : { eventConfig: source.eventConfig, taggingStyle: source.taggingStyle }),
  };
}

/** El contrato por plataforma tiene que viajar al runner: si falta, el item "pasa" ignorando sus expectativas. */
function suiteItem(item: PendingItem, eventConfig = item.qaSpec!.eventConfig): QaSuiteItem & QaItemSetup {
  const spec = item.qaSpec!;
  return {
    itemId: item.id,
    taggingStyle: spec.taggingStyle,
    interactions: spec.interactions,
    expectedEvent: spec.expectedEvent,
    eventConfig,
    networkMatch: spec.networkMatch,
    networkMatchAll: spec.networkMatchAll,
    expectHits: spec.expectHits,
    runs: spec.runs,
    validatePayload: spec.validatePayload,
    platformExpectations: spec.platformExpectations,
    isBase: item.isBase,
    viewport: spec.viewport,
    simulate: spec.simulate,
  };
}

/** Por qué no pasó: el sitio lo impidió, la prueba no llegó a correr o falló. */
const NOT_PASSED: Partial<Record<FailureCategory, TestEvidence['status']>> = {
  external_block: 'blocked',
  unattributable: 'blocked',
  send_not_seen: 'blocked',
  preview_not_served: 'not_run',
  page_unreachable: 'not_run',
  invalid_test: 'not_run',
  emitter_failed: 'not_run',
};

/** Dice con qué constructor se probó o cuál falta, en vez de dejar un tiempo agotado sin explicación. */
function withBuilder(
  classification: FailureClassification,
  result: QASuiteResult,
  { source, waitingFor }: Pick<QaCycleInput, 'source' | 'waitingFor'>
): FailureClassification {
  if (source) {
    return {
      ...classification,
      reason: `${classification.reason} Se probó junto con los cambios aprobados y sin publicar de «${source.propertyAlias}»: en el sitio llega cuando publiques las dos.`,
    };
  }
  if (
    !waitingFor ||
    result.passed ||
    classification.category === 'external_block' ||
    classification.category === 'page_unreachable' ||
    classification.category === 'preview_not_served'
  )
    return classification;
  return {
    action: 'in_review',
    category: 'emitter_failed',
    reason: `El evento «${result.expectedEvent}» lo crea «${waitingFor}», que todavía no lo publicó ni lo tiene aprobado, así que aquí no pudo llegar. Prueba primero esa propiedad y vuelve a probar esta.${result.sentToSite ? ' La prueba hizo un envío real al sitio: volver a probar lo haría otra vez.' : ''}`,
  };
}

async function persistAndClassify(
  item: PendingItem,
  result: QaEvidenceResult,
  attempt: number,
  fingerprint: string | null,
  { source, waitingFor }: Pick<QaCycleInput, 'source' | 'waitingFor'> = {}
): Promise<QaCycleOutcome> {
  const pendingItemId = item.id;
  const safe = cleanResult(result);
  const found = withBuilder(classifyFailure(result, attempt), result, { source, waitingFor });
  const classification = { ...found, reason: String(cleanValue('reason', found.reason)) };
  const status = result.passed
    ? 'passed'
    : ((classification.category && NOT_PASSED[classification.category]) ?? 'failed');
  // 'external_block' (CAPTCHA/detección de bot, ver failure-classifier.ts)
  // es la única categoría que no mapea 1:1 a `classification.action` — la
  // automatización nunca pudo determinar el resultado, así que no es un
  // 'in_review' genérico (config a corregir) sino 'manual_required' (un
  // humano tiene que confirmarlo, no hay nada que "arreglar" en el tag).
  const qaStatus =
    classification.action === 'retry'
      ? 'pending'
      : ['external_block', 'preview_not_served', 'unattributable', 'send_not_seen'].includes(
            classification.category ?? ''
          )
        ? 'manual_required'
        : classification.action;
  // `result.error` es el mensaje crudo de Playwright y no se muestra tal cual. `classification.reason` es la
  // explicación en palabras simples; se guarda junto al resultado crudo, para no perder el detalle técnico.
  const summary = {
    passed: result.passed,
    reason: classification.reason,
    category: classification.category,
    error: safe.error?.slice(0, 600) ?? null,
    expectedEvent: result.expectedEvent,
    hitCount: result.hitCount ?? null,
    platforms: [...new Set((result.tracking?.hits ?? []).map((hit) => hit.platform))],
    attempt,
    testedAt: new Date().toISOString(),
    evidenceFile: saveJsonEvidence(`qa-${pendingItemId}`, safe),
  };
  await updatePendingItemQaResult(
    pendingItemId,
    qaStatus,
    summary,
    fingerprint,
    buildEvidence(result, item.qaSpec!, status, fingerprint ?? '')
  );
  return { classification, result: safe };
}
