/**
 * Validación en vivo del Catálogo con navegador y correo simulados
 * (catalog/validation/service.ts, live-check.ts, notify.ts):
 * SDK por dataLayer vs. nativo por red, motivo en lenguaje simple, aviso por
 * correo una vez por racha, caída en GA4 → validación inmediata y falsa
 * alarma, y la recuperación de una sola validación por evento.
 */
import { randomUUID } from 'node:crypto';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';

process.env.CATALOG_VALIDATION_DELAY_MS = '0';

import { db } from '../src/db/client.js';
import {
  catalogEventValidations,
  catalogEventValidationState,
  gtmProperties,
  notificationPreferences,
  organization,
  pendingItems,
  propertyAccess,
  publishedEventsCatalog,
  user,
} from '../src/db/schema.js';
import type { QASuiteResult } from '../src/browser/types.js';
import type { EmailGateway } from '../src/notifications/email-gateway.js';
import {
  onGa4HealthEvaluated,
  requestValidations,
  runDueValidations,
  setValidationDependenciesForTests,
  validationQueueIdle,
} from '../src/catalog/validation/service.js';
import { attachHealth } from '../src/catalog/validation/health.js';
import { OUT_OF_SCOPE_REASON, runLiveValidation } from '../src/catalog/validation/live-check.js';
import type { ContainerRoleRecord } from '../src/gtm/container-roles.js';
import { getCatalogEvent, getState, listResults, startCorrection } from '../src/catalog/validation/store.js';
import type { EventHealthResult } from '../src/ga4/evaluator.js';

const ORG_ID = 'org-validation-service';
const ALIAS = 'sitio-validacion';
const USER_ID = 'user-validation-service';

const runner = vi.fn<(config: { baseUrl: string; item: { itemId: string } }) => Promise<QASuiteResult>>();
const sendEmail = vi.fn<EmailGateway['sendEmail']>();
const gateway: EmailGateway = { sendEmail };

function passed(itemId: string): QASuiteResult {
  return { itemId, sessionId: 's', passed: true, expectedEvent: 'x', observedDataLayer: [{ event: 'custom.track', event_name: 'compra' }] };
}

function failed(itemId: string, error: string): QASuiteResult {
  return { itemId, sessionId: 's', passed: false, expectedEvent: 'x', observedDataLayer: [], error };
}

async function insertEvent(options: {
  eventName: string;
  spec?: Record<string, unknown> | null;
  publishedAt?: Date;
  configFingerprint?: string;
}) {
  const pendingItemId = randomUUID();
  if (options.spec !== null) {
    await db.insert(pendingItems).values({
      id: pendingItemId,
      propertyAlias: ALIAS,
      workspaceId: 'ws-1',
      entityType: 'tag',
      entityId: randomUUID(),
      entityName: options.eventName,
      requestedAt: new Date(),
      qaStatus: 'approved',
      qaSpec: options.spec ?? {
        baseUrl: 'https://tienda.ejemplo.com/',
        interactions: [{ type: 'click', selector: '#comprar' }],
        expectedEvent: options.eventName,
        eventConfig: { id: 'evt-1', name: options.eventName, eventType: 'custom' },
      },
    });
  }
  const id = randomUUID();
  await db.insert(publishedEventsCatalog).values({
    id,
    propertyAlias: ALIAS,
    eventName: options.eventName,
    tagName: options.eventName,
    triggerName: `Trigger ${options.eventName}`,
    triggerCondition: 'customEvent',
    parameters: [],
    status: 'active',
    containerVersionId: '10',
    publishedAt: options.publishedAt ?? new Date(Date.now() - 48 * 3600_000),
    approvedBy: 'persona@ejemplo.com',
    qaEvidenceUrl: options.spec === null ? null : `/api/pending-items/${pendingItemId}/qa-result`,
    configFingerprint: options.configFingerprint ?? 'huella-inicial',
  });
  return (await getCatalogEvent(id))!;
}

beforeAll(async () => {
  await db.insert(organization).values({ id: ORG_ID, name: 'Org validación', slug: ORG_ID, createdAt: new Date() });
  await db.insert(gtmProperties).values({
    alias: ALIAS,
    accountId: 'a',
    containerId: 'c',
    credentialsRef: 'r',
    activeWorkspaceId: 'ws-1',
    organizationId: ORG_ID,
  });
  await db.insert(user).values({ id: USER_ID, name: 'Persona', email: 'persona-validacion@ejemplo.com' });
  await db.insert(propertyAccess).values({
    id: randomUUID(),
    propertyAlias: ALIAS,
    organizationId: ORG_ID,
    userId: USER_ID,
    role: 'viewer',
    createdAt: new Date(),
  });
  await db.insert(notificationPreferences).values({ userId: USER_ID, email: 'persona-validacion@ejemplo.com' });
});

beforeEach(async () => {
  runner.mockReset();
  sendEmail.mockReset();
  sendEmail.mockResolvedValue(undefined);
  setValidationDependenciesForTests({ runner: runner as never, gateway });
  await db.delete(catalogEventValidations);
  await db.delete(catalogEventValidationState);
  await db.delete(publishedEventsCatalog);
});

afterEach(() => setValidationDependenciesForTests({}));

async function validate(event: Awaited<ReturnType<typeof insertEvent>>, trigger: 'manual' | 'scheduled' | 'ga4_drop' = 'manual') {
  await requestValidations([event], trigger, trigger === 'manual' ? USER_ID : null);
  await validationQueueIdle();
}

describe('validación en vivo', () => {
  it('evento del SDK: repite la interacción guardada y lo verifica por dataLayer, sin crear versiones', async () => {
    const event = await insertEvent({ eventName: 'compra' });
    runner.mockImplementation(async ({ item }) => passed(item.itemId));
    await validate(event);

    expect(runner).toHaveBeenCalledTimes(1);
    const [{ baseUrl, item }] = runner.mock.calls[0]!;
    expect(baseUrl).toBe('https://tienda.ejemplo.com/');
    expect(item).toMatchObject({ interactions: [{ type: 'click', selector: '#comprar' }], runs: 1, eventConfig: { name: 'compra' } });

    const [result] = await listResults(event.id);
    expect(result).toMatchObject({ outcome: 'passed', checkedVia: 'datalayer', trigger: 'manual', requestedBy: USER_ID });
    const state = await getState(event.id);
    expect(state).toMatchObject({ lastOutcome: 'passed', queuedAt: null });
    const [row] = await attachHealth([event]);
    expect(row!.health).toMatchObject({ status: 'activo', lastOutcome: 'passed', frequencyHours: 24 });
  });

  it('evento nativo: lo verifica por el hit de red de la plataforma', async () => {
    const event = await insertEvent({
      eventName: 'lead_meta',
      spec: {
        baseUrl: 'https://tienda.ejemplo.com/contacto',
        interactions: [{ type: 'click', selector: '#enviar' }],
        expectedEvent: 'Lead',
        taggingStyle: 'native',
        platformExpectations: [{ platform: 'meta', event: 'Lead' }],
      },
    });
    runner.mockImplementation(async ({ item }) => passed(item.itemId));
    await validate(event);
    const [{ item }] = runner.mock.calls[0]!;
    // Mismo estilo que el QA: el runner no espera el SDK ni arma un matcher de dataLayer.
    expect(item).toMatchObject({ taggingStyle: 'native', platformExpectations: [{ platform: 'meta', event: 'Lead' }] });
    const [result] = await listResults(event.id);
    expect(result).toMatchObject({ outcome: 'passed', checkedVia: 'network' });
  });

  it('respeta el alcance del contenedor: fuera de él no abre el navegador ni marca un fallo', async () => {
    const event = await insertEvent({ eventName: 'compra_alcance' });
    const role = (routes: string[]): ContainerRoleRecord => ({
      propertyAlias: ALIAS,
      roles: ['builder'],
      confirmed: true,
      confirmedAt: null,
      confirmedBy: null,
      scope: { type: 'routes', host: 'tienda.ejemplo.com', routes },
      receivesFrom: [],
    });
    runner.mockImplementation(async ({ item }) => passed(item.itemId));

    const outside = await runLiveValidation(event, runner as never, async () => role(['/checkout']));
    expect(outside).toMatchObject({ outcome: 'unavailable', reason: OUT_OF_SCOPE_REASON });
    expect(runner).not.toHaveBeenCalled();

    const inside = await runLiveValidation(event, runner as never, async () => role(['/*']));
    expect(inside).toMatchObject({ outcome: 'passed', checkedVia: 'datalayer' });
    // Sin roles confirmados no hay alcance que respetar.
    const unconfirmed = await runLiveValidation(event, runner as never, async () => ({ ...role(['/checkout']), confirmed: false }));
    expect(unconfirmed.outcome).toBe('passed');
  });

  it('el elemento que ya no existe → «Fallido» con el motivo en lenguaje simple, evidencia y un solo correo por racha', async () => {
    const event = await insertEvent({ eventName: 'compra' });
    runner.mockImplementation(async ({ item }) => failed(item.itemId, "page.click: Timeout 5000ms exceeded. waiting for locator('#comprar')"));
    await validate(event);

    const [result] = await listResults(event.id);
    expect(result!.outcome).toBe('failed');
    expect(result!.reason).toBe('El elemento ya no existe en la página o cambió. Por eso no se pudo repetir la acción del evento.');
    expect(result!.evidence).toMatchObject({ pageUrl: 'https://tienda.ejemplo.com/', technicalDetail: expect.stringContaining('#comprar') });
    const [row] = await attachHealth([event]);
    expect(row!.health).toMatchObject({ status: 'fallido', reason: result!.reason });

    expect(sendEmail).toHaveBeenCalledTimes(1);
    expect(sendEmail.mock.calls[0]![0]).toMatchObject({
      to: ['persona-validacion@ejemplo.com'],
      subject: expect.stringContaining('compra'),
    });

    // Sigue fallando: no se repite el correo.
    await validate(event, 'scheduled');
    expect(sendEmail).toHaveBeenCalledTimes(1);

    // Se recupera y vuelve a fallar: es una racha nueva, se avisa de nuevo.
    runner.mockImplementationOnce(async ({ item }) => passed(item.itemId));
    await validate(event, 'scheduled');
    await validate(event, 'scheduled');
    expect(sendEmail).toHaveBeenCalledTimes(2);
  });

  it('respeta la preferencia de notificaciones: sin el aviso activo no hay correo, pero el estado se ve igual', async () => {
    await db.update(notificationPreferences).set({ notifyValidationFailures: false }).where(eq(notificationPreferences.userId, USER_ID));
    try {
      const event = await insertEvent({ eventName: 'compra' });
      runner.mockImplementation(async ({ item }) => failed(item.itemId, 'page.waitForFunction: Timeout 5000ms exceeded.'));
      await validate(event);
      expect(sendEmail).not.toHaveBeenCalled();
      const [row] = await attachHealth([event]);
      expect(row!.health!.status).toBe('fallido');
    } finally {
      await db.update(notificationPreferences).set({ notifyValidationFailures: true }).where(eq(notificationPreferences.userId, USER_ID));
    }
  });

  it('un evento en corrección («Pendiente») no manda correo al fallar', async () => {
    const event = await insertEvent({ eventName: 'compra' });
    await startCorrection([event], USER_ID, new Date());
    runner.mockImplementation(async ({ item }) => failed(item.itemId, 'page.waitForFunction: Timeout 5000ms exceeded.'));
    await validate(event);
    expect(sendEmail).not.toHaveBeenCalled();
    const [row] = await attachHealth([event]);
    expect(row!.health!.status).toBe('pendiente');
  });

  it('sin prueba guardada o con el sitio caído no se puede determinar: no cambia el estado ni avisa', async () => {
    const withoutSpec = await insertEvent({ eventName: 'sin_prueba', spec: null });
    await validate(withoutSpec);
    expect(runner).not.toHaveBeenCalled();
    const [result] = await listResults(withoutSpec.id);
    expect(result).toMatchObject({ outcome: 'unavailable' });
    expect(result!.reason).toContain('no tiene una prueba guardada');

    const offline = await insertEvent({ eventName: 'sitio_caido' });
    runner.mockImplementation(async ({ item }) => failed(item.itemId, 'page.goto: net::ERR_NAME_NOT_RESOLVED at https://tienda.ejemplo.com/'));
    await validate(offline);
    const [offlineResult] = await listResults(offline.id);
    expect(offlineResult!.outcome).toBe('unavailable');
    expect(sendEmail).not.toHaveBeenCalled();
    const rows = await attachHealth([withoutSpec, offline]);
    expect(rows.map((row) => row.health!.status)).toEqual(['inactivo', 'inactivo']);
    expect(rows[1]!.health!.reason).toContain('No se pudo abrir la página');
  });

  it('evento cruzado: el lado receptor repite las interacciones del emisor', async () => {
    const { eventContracts } = await import('../src/db/schema.js');
    const emitterId = randomUUID();
    await db.insert(pendingItems).values({
      id: emitterId,
      propertyAlias: ALIAS,
      workspaceId: 'ws-1',
      entityType: 'tag',
      entityId: randomUUID(),
      entityName: 'Emisor',
      requestedAt: new Date(),
      qaStatus: 'approved',
      qaSpec: { baseUrl: 'https://tienda.ejemplo.com/', interactions: [{ type: 'click', selector: '#emisor' }], expectedEvent: 'cruzado' },
    });
    const receiver = await insertEvent({
      eventName: 'cruzado',
      spec: { baseUrl: 'https://tienda.ejemplo.com/', interactions: [], expectedEvent: 'cruzado' },
    });
    const receiverItemId = receiver.qaEvidenceUrl!.split('/')[3]!;
    await db.insert(eventContracts).values({
      id: randomUUID(),
      eventName: 'cruzado',
      emitterProperty: ALIAS,
      emitterItemId: emitterId,
      receiverProperty: ALIAS,
      receiverItemId,
      parametersSchema: {},
      mechanism: 'dataLayer',
    });
    runner.mockImplementation(async ({ item }) => passed(item.itemId));
    await validate(receiver);
    expect(runner.mock.calls[0]![0].item).toMatchObject({ interactions: [{ type: 'click', selector: '#emisor' }] });
  });
});

describe('caída en GA4 entre validaciones', () => {
  const health = (eventName: string, status: EventHealthResult['status']): EventHealthResult => ({
    eventName,
    dateHour: '2026120610',
    count: 0,
    status,
    anomalousRise: false,
    baseline: null,
    outOfSetByCapacity: false,
  });

  it('una caída nueva valida enseguida; si pasa, queda como posible falsa alarma', async () => {
    const event = await insertEvent({ eventName: 'compra' });
    runner.mockImplementation(async ({ item }) => passed(item.itemId));

    await onGa4HealthEvaluated(ALIAS, [health('compra', 'caido')], new Date());
    await validationQueueIdle();
    expect(runner).toHaveBeenCalledTimes(1);
    const [result] = await listResults(event.id);
    expect(result).toMatchObject({ trigger: 'ga4_drop', outcome: 'passed', possibleFalseAlarm: true });
    const [row] = await attachHealth([event]);
    expect(row!.health).toMatchObject({ status: 'activo', possibleFalseAlarm: true, ga4Status: 'caido' });
    expect(row!.health!.reason).toContain('falsa alarma');

    // La misma caída en la vuelta siguiente no vuelve a disparar otra validación.
    await onGa4HealthEvaluated(ALIAS, [health('compra', 'caido')], new Date());
    await validationQueueIdle();
    expect(runner).toHaveBeenCalledTimes(1);

    // GA4 se normaliza y vuelve a caer: es una caída nueva.
    await onGa4HealthEvaluated(ALIAS, [health('compra', 'normal')], new Date());
    await onGa4HealthEvaluated(ALIAS, [health('compra', 'degradado')], new Date());
    await validationQueueIdle();
    expect(runner).toHaveBeenCalledTimes(2);
  });

  it('una caída sin validación posterior muestra el estado del Monitoreo', async () => {
    const event = await insertEvent({ eventName: 'compra' });
    let finish!: () => void;
    runner.mockImplementation(
      ({ item }) =>
        new Promise((resolve) => {
          finish = () => resolve(passed(item.itemId));
        })
    );
    await onGa4HealthEvaluated(ALIAS, [health('compra', 'degradado')], new Date());
    const [row] = await attachHealth([event]);
    expect(row!.health).toMatchObject({ status: 'degradado', queued: true });
    await vi.waitFor(() => expect(runner).toHaveBeenCalled());
    finish();
    await validationQueueIdle();
  });
});

describe('validación programada', () => {
  it('tras días con la app cerrada, valida cada evento vencido una sola vez', async () => {
    const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 3600_000);
    const first = await insertEvent({ eventName: 'evento_a' });
    const second = await insertEvent({ eventName: 'evento_b' });
    await db.insert(catalogEventValidationState).values([
      { catalogEventId: first.id, propertyAlias: ALIAS, lastAttemptAt: sevenDaysAgo, frequencyHours: 1 },
      { catalogEventId: second.id, propertyAlias: ALIAS, lastAttemptAt: sevenDaysAgo },
    ]);
    runner.mockImplementation(async ({ item }) => passed(item.itemId));

    const firstRound = await runDueValidations();
    // Una segunda vuelta mientras la primera sigue en cola no duplica nada.
    const secondRound = await runDueValidations();
    await validationQueueIdle();
    expect(firstRound.queued).toBe(2);
    expect(secondRound.queued).toBe(0);
    expect(runner).toHaveBeenCalledTimes(2);

    // Recién validados: la siguiente vuelta no encola nada.
    expect((await runDueValidations()).queued).toBe(0);
  });

  it('otra publicación de la propiedad que no cambia este evento no cierra su «Pendiente»', async () => {
    // Misma huella que al abrir la corrección, aunque `published_at` avanzó.
    const event = await insertEvent({ eventName: 'sin_cambios', publishedAt: new Date(), configFingerprint: 'huella-inicial' });
    await db.insert(catalogEventValidationState).values({
      catalogEventId: event.id,
      propertyAlias: ALIAS,
      lastAttemptAt: new Date(Date.now() - 3600_000),
      lastOutcome: 'failed',
      lastValidatedAt: new Date(Date.now() - 3600_000),
      correctionStartedAt: new Date(Date.now() - 2 * 3600_000),
      correctionBaseline: 'cfg:huella-inicial',
    });
    runner.mockImplementation(async ({ item }) => passed(item.itemId));
    // No se adelanta ninguna validación: no hay corrección publicada que comprobar.
    expect((await runDueValidations()).queued).toBe(0);
    let [row] = await attachHealth([event]);
    expect(row!.health!.status).toBe('pendiente');

    // Aunque alguien la valide a mano y pase, la corrección sigue abierta.
    await validate(event);
    expect((await getState(event.id))!.correctionStartedAt).not.toBeNull();
    [row] = await attachHealth([event]);
    expect(row!.health!.status).toBe('pendiente');
  });

  it('una corrección ya publicada se valida en la vuelta siguiente aunque no le toque por frecuencia', async () => {
    // La versión publicada cambió la etiqueta: la huella ya no es la de la línea base.
    const event = await insertEvent({ eventName: 'corregido', publishedAt: new Date(), configFingerprint: 'huella-corregida' });
    await db.insert(catalogEventValidationState).values({
      catalogEventId: event.id,
      propertyAlias: ALIAS,
      lastAttemptAt: new Date(Date.now() - 3600_000),
      lastOutcome: 'failed',
      lastValidatedAt: new Date(Date.now() - 3600_000),
      correctionStartedAt: new Date(Date.now() - 30 * 60_000),
      correctionBaseline: 'cfg:huella-inicial',
    });
    runner.mockImplementation(async ({ item }) => passed(item.itemId));
    expect((await runDueValidations()).queued).toBe(1);
    await validationQueueIdle();
    const state = await getState(event.id);
    // Validada después de publicar: la corrección queda cerrada.
    expect(state).toMatchObject({ lastOutcome: 'passed', correctionStartedAt: null });
    const [row] = await attachHealth([event]);
    expect(row!.health!.status).toBe('activo');
  });
});
