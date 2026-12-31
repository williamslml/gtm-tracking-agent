/**
 * Orquestación testable del ciclo de QA por item — se mockean los
 * bordes externos (gtm.tools/browser.tools) y se usa el estado local real
 * para los pendientes.
 */
import { readFileSync } from 'node:fs';
import { afterEach, describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../src/mcp/tools/gtm.tools.js', () => ({
  gtm_bind_qa_environment: vi.fn(async () => ({ environmentId: 'env-1', authorizationCode: 'auth-1' })),
}));

vi.mock('../src/mcp/tools/browser.tools.js', () => ({
  browser_run_qa_suite: vi.fn(),
}));

vi.mock('../src/browser/runner.js', () => ({
  runPairedQaSuite: vi.fn(),
}));

const getVersion = vi.fn();
const listVersions = vi.fn(async (_property: { alias: string }): Promise<Array<{ containerVersionId: string }>> => []);

vi.mock('../src/gtm/client.js', () => ({
  resolveContainerPublicId: vi.fn(async (propertyAlias: string) => `GTM-${propertyAlias.toUpperCase()}`),
  getProperty: vi.fn(async (propertyAlias: string) => ({ alias: propertyAlias })),
  getGtmClient: vi.fn(() => ({ getVersion, listVersions })),
}));

import { gtm_bind_qa_environment } from '../src/mcp/tools/gtm.tools.js';
import { browser_run_qa_suite } from '../src/mcp/tools/browser.tools.js';
import { runPairedQaSuite } from '../src/browser/runner.js';
import { resolveContainerPublicId } from '../src/gtm/client.js';
import { registerPendingItem, getPendingItem, updatePendingItemQaResult } from '../src/gtm/pending-items.js';
import { recordEventContract } from '../src/gtm/contracts.js';
import { runQaCycleForItem } from '../src/qa/run-qa-cycle.js';
import { testedFingerprint } from '../src/catalog/config-fingerprint.js';

const qaSpec = {
  baseUrl: 'https://ejemplo.com',
  interactions: [{ type: 'click' as const, selector: '#btn-demo' }],
  expectedEvent: 'generate_lead',
};

beforeEach(() => {
  vi.clearAllMocks();
  // La versión servida tiene que CONTENER la entidad del item (ver
  // assertEntityPresentInVersion): sin esto el QA no puede probar nada.
  getVersion.mockResolvedValue({
    tag: [
      { tagId: 'tag-1', name: '[Agent] Custom HTML' },
      { tagId: 'tag-2', name: '[Agent] GA4' },
    ],
    trigger: [{ triggerId: 't1', name: '[Agent] click' }],
    variable: [{ variableId: 'v1', name: '[Agent] variable' }],
  });
});

describe('runQaCycleForItem', () => {
  it('NO acepta otro tag con el MISMO nombre como si fuera la entidad del item (guarda por id)', async () => {
    // Los nombres de GTM no son únicos: aceptar `entity.name === entityName` hacía
    // pasar la guarda con otro tag homónimo y el QA corría contra una versión sin
    // la entidad real.
    const { id } = await registerPendingItem(
      'demo',
      'ws-1',
      { entityType: 'tag', entityId: 'tag-999', entityName: '[Agent] GA4' },
      qaSpec
    );
    await expect(
      runQaCycleForItem({ propertyAlias: 'demo', pendingItemId: id, containerVersionId: 'v-1', attempt: 1 })
    ).rejects.toThrow(/no contiene/i);
  });

  it('liga el environment, corre la suite y marca el item como pass', async () => {
    const { id } = await registerPendingItem(
      'demo',
      'ws-1',
      { entityType: 'trigger', entityId: 't1', entityName: '[Agent] click' },
      qaSpec
    );
    vi.mocked(browser_run_qa_suite).mockResolvedValueOnce([
      {
        itemId: id,
        sessionId: 's1',
        passed: true,
        expectedEvent: 'generate_lead',
        observedDataLayer: [{ event: 'generate_lead' }],
      },
    ]);

    const outcome = await runQaCycleForItem({
      propertyAlias: 'demo',
      pendingItemId: id,
      containerVersionId: 'v1',
      attempt: 1,
    });

    expect(gtm_bind_qa_environment).toHaveBeenCalledWith('demo', 'v1');
    expect(browser_run_qa_suite).toHaveBeenCalledWith(
      expect.objectContaining({ baseUrl: qaSpec.baseUrl, authorizationCode: 'auth-1', environmentId: 'env-1' })
    );
    expect(outcome.classification.action).toBe('approved');

    const item = await getPendingItem(id);
    expect(item.qaStatus).toBe('approved');
  });

  it('deja el item en pending si el clasificador dice retry', async () => {
    const { id } = await registerPendingItem(
      'demo',
      'ws-1',
      { entityType: 'trigger', entityId: 't1', entityName: '[Agent] click' },
      qaSpec
    );
    vi.mocked(browser_run_qa_suite).mockResolvedValueOnce([
      {
        itemId: id,
        sessionId: 's1',
        passed: false,
        expectedEvent: 'generate_lead',
        observedDataLayer: [],
        error: 'waiting for selector "#btn-demo" failed: timeout',
      },
    ]);

    const outcome = await runQaCycleForItem({
      propertyAlias: 'demo',
      pendingItemId: id,
      containerVersionId: 'v1',
      attempt: 1,
    });

    expect(outcome.classification.action).toBe('retry');
    const item = await getPendingItem(id);
    expect(item.qaStatus).toBe('pending');
  });

  it('ni lo guardado ni lo devuelto llevan los datos personales que vio la prueba', async () => {
    const { id } = await registerPendingItem(
      'demo',
      'ws-1',
      { entityType: 'trigger', entityId: 't1', entityName: '[Agent] click' },
      qaSpec
    );
    vi.mocked(browser_run_qa_suite).mockResolvedValueOnce([
      {
        itemId: id,
        sessionId: 's1',
        passed: false,
        expectedEvent: 'generate_lead',
        observedDataLayer: [{ event: 'generate_lead', email: 'ana@mail.com' }],
        error: 'Se esperaban 1 envío(s) y salieron 2 para ana@mail.com.',
      },
    ]);
    const outcome = await runQaCycleForItem({
      propertyAlias: 'demo',
      pendingItemId: id,
      containerVersionId: 'v1',
      attempt: 1,
    });
    const saved = (await getPendingItem(id)).lastQaResult as { evidenceFile: string };
    for (const text of [JSON.stringify(outcome), JSON.stringify(saved), readFileSync(saved.evidenceFile, 'utf8')]) {
      expect(text).toContain('generate_lead');
      expect(text).not.toContain('ana@mail.com');
    }
  });

  it('marca needs_review cuando se agotan los intentos', async () => {
    const { id } = await registerPendingItem(
      'demo',
      'ws-1',
      { entityType: 'trigger', entityId: 't1', entityName: '[Agent] click' },
      qaSpec
    );
    vi.mocked(browser_run_qa_suite).mockResolvedValueOnce([
      {
        itemId: id,
        sessionId: 's1',
        passed: false,
        expectedEvent: 'generate_lead',
        observedDataLayer: [],
        error: 'waiting for selector "#btn-demo" failed: timeout',
      },
    ]);

    const outcome = await runQaCycleForItem({
      propertyAlias: 'demo',
      pendingItemId: id,
      containerVersionId: 'v1',
      attempt: 3,
    });

    expect(outcome.classification.action).toBe('in_review');
    const item = await getPendingItem(id);
    expect(item.qaStatus).toBe('in_review');
    expect(item.lastQaResult).toMatchObject({ passed: false });
    // El mensaje crudo de Playwright (`error`) no es apto para mostrarle a
    // la persona: `reason` es la explicación en lenguaje simple.
    expect((item.lastQaResult as { reason: string }).reason).toBe(outcome.classification.reason);
  });

  it('marca manual_required (no in_review genérico) cuando el clasificador detecta un bloqueo externo, incluso en el primer intento', async () => {
    const { id } = await registerPendingItem(
      'demo',
      'ws-1',
      { entityType: 'trigger', entityId: 't1', entityName: '[Agent] click' },
      qaSpec
    );
    vi.mocked(browser_run_qa_suite).mockResolvedValueOnce([
      {
        itemId: id,
        sessionId: 's1',
        passed: false,
        expectedEvent: 'generate_lead',
        observedDataLayer: [],
        error: 'Please complete the CAPTCHA to continue',
      },
    ]);

    const outcome = await runQaCycleForItem({
      propertyAlias: 'demo',
      pendingItemId: id,
      containerVersionId: 'v1',
      attempt: 1,
    });

    expect(outcome.classification.category).toBe('external_block');
    const item = await getPendingItem(id);
    expect(item.qaStatus).toBe('manual_required');
  });

  it('no corre el QA si la versión no contiene la entidad del item (falso "dataLayer vacío")', async () => {
    // Regresión: un QA contra una versión que no incluía el tag
    // del item devolvía dataLayer vacío y quedaba en `in_review`, igual que si
    // el tag estuviera roto. Ahora falla con el motivo real, antes de abrir el
    // navegador.
    const { id } = await registerPendingItem(
      'demo',
      'ws-1',
      { entityType: 'tag', entityId: 'tag-que-no-esta', entityName: '[Agent] borrado' },
      qaSpec
    );

    await expect(
      runQaCycleForItem({ propertyAlias: 'demo', pendingItemId: id, containerVersionId: 'v1', attempt: 1 })
    ).rejects.toThrow(/no contiene tag "\[Agent\] borrado"/);
    expect(browser_run_qa_suite).not.toHaveBeenCalled();
    expect(gtm_bind_qa_environment).not.toHaveBeenCalled();
  });

  it('lanza AppError si el pending_item no tiene qaSpec', async () => {
    const { id } = await registerPendingItem(
      'demo',
      'ws-1',
      { entityType: 'trigger', entityId: 't1', entityName: '[Agent] click' },
      null as unknown as typeof qaSpec
    );

    await expect(
      runQaCycleForItem({ propertyAlias: 'demo', pendingItemId: id, containerVersionId: 'v1', attempt: 1 })
    ).rejects.toThrow(/no tiene una prueba registrada/);
  });

  it('si aparece otra versión durante la prueba, el resultado no cuenta', async () => {
    const { id } = await registerPendingItem(
      'demo',
      'ws-1',
      { entityType: 'tag', entityId: 'tag-1', entityName: 'Lead' },
      qaSpec
    );
    vi.mocked(browser_run_qa_suite).mockImplementationOnce(async () => {
      listVersions.mockResolvedValueOnce([{ containerVersionId: '9' }]);
      return [
        {
          itemId: id,
          sessionId: 's1',
          passed: true,
          expectedEvent: 'generate_lead',
          observedDataLayer: [{ event: 'generate_lead' }],
        },
      ];
    });
    await expect(
      runQaCycleForItem({ propertyAlias: 'demo', pendingItemId: id, containerVersionId: '8', attempt: 1 })
    ).rejects.toThrow(/otra versión/);
    expect((await getPendingItem(id)).qaStatus).toBe('pending');
  });

  it('al esperar al constructor no pierde el aviso de que la prueba hizo un envío real', async () => {
    const { id } = await registerPendingItem(
      'demo',
      'ws-1',
      { entityType: 'tag', entityId: 'tag-1', entityName: 'Lead' },
      qaSpec
    );
    vi.mocked(browser_run_qa_suite).mockResolvedValueOnce([
      {
        itemId: id,
        sessionId: 's1',
        passed: false,
        expectedEvent: 'generate_lead',
        observedDataLayer: [],
        sentToSite: true,
      },
    ]);
    const { classification } = await runQaCycleForItem({
      propertyAlias: 'demo',
      pendingItemId: id,
      containerVersionId: 'v1',
      attempt: 1,
      waitingFor: 'constructor',
    });
    expect(classification.reason).toMatch(/lo crea «constructor».*envío real/);
  });

  it('un evento de dos propiedades no admite repeticiones: lo dice en vez de ignorarlas', async () => {
    const own = await registerPendingItem(
      'demo',
      'ws-1',
      { entityType: 'tag', entityId: 'tag-1', entityName: 'A' },
      { ...qaSpec, runs: 3 }
    );
    const other = await registerPendingItem(
      'demo-2',
      'ws-2',
      { entityType: 'tag', entityId: 'tag-2', entityName: 'B' },
      qaSpec
    );
    await recordEventContract({
      eventName: 'generate_lead',
      emitterProperty: 'demo',
      emitterItemId: own.id,
      receiverProperty: 'demo-2',
      receiverItemId: other.id,
      parametersSchema: {},
      mechanism: 'dataLayer',
    });
    await expect(
      runQaCycleForItem({
        propertyAlias: 'demo',
        pendingItemId: own.id,
        containerVersionId: '1',
        attempt: 1,
        pairedItem: { propertyAlias: 'demo-2', pendingItemId: other.id, containerVersionId: '1' },
      })
    ).rejects.toThrow(/no admite runs/);
    expect(runPairedQaSuite).not.toHaveBeenCalled();
  });

  describe('la otra propiedad cambia', () => {
    const passed = { sessionId: 's', passed: true, expectedEvent: 'generate_lead', observedDataLayer: [] };
    /** Una versión nueva de «demo-2» aparece mientras el navegador prueba. */
    const newVersionInOther = () =>
      listVersions.mockImplementation(async ({ alias }) => (alias === 'demo-2' ? [{ containerVersionId: '9' }] : []));

    async function pair() {
      const add = async (alias: string, entityId: string) =>
        (await registerPendingItem(alias, 'ws-1', { entityType: 'tag', entityId, entityName: entityId }, qaSpec)).id;
      return { own: await add('demo', 'tag-1'), other: await add('demo-2', 'tag-2') };
    }

    afterEach(() => {
      listVersions.mockImplementation(async () => []);
    });

    it('durante la prueba cruzada: el resultado no cuenta para ninguna', async () => {
      const { own, other } = await pair();
      await recordEventContract({
        eventName: 'generate_lead',
        emitterProperty: 'demo',
        emitterItemId: own,
        receiverProperty: 'demo-2',
        receiverItemId: other,
        parametersSchema: {},
        mechanism: 'dataLayer',
      });
      vi.mocked(runPairedQaSuite).mockImplementationOnce(async () => {
        newVersionInOther();
        return [
          { ...passed, itemId: own },
          { ...passed, itemId: other },
        ];
      });
      await expect(
        runQaCycleForItem({
          propertyAlias: 'demo',
          pendingItemId: own,
          containerVersionId: '8',
          attempt: 1,
          pairedItem: { propertyAlias: 'demo-2', pendingItemId: other, containerVersionId: '8' },
        })
      ).rejects.toThrow(/otra versión/);
      expect((await getPendingItem(own)).qaStatus).toBe('pending');
      expect((await getPendingItem(other)).qaStatus).toBe('pending');
    });

    it('durante la prueba con el evento del constructor: el resultado no cuenta', async () => {
      const { own, other } = await pair();
      const builder = { tag: [{ tagId: 'tag-1' }, { tagId: 'tag-2' }] };
      await updatePendingItemQaResult(other, 'approved', null, testedFingerprint(builder, 'tag-2'));
      getVersion.mockResolvedValue(builder);
      vi.mocked(browser_run_qa_suite).mockImplementationOnce(async () => {
        newVersionInOther();
        return [{ ...passed, itemId: own }];
      });
      await expect(
        runQaCycleForItem({
          propertyAlias: 'demo',
          pendingItemId: own,
          containerVersionId: '8',
          attempt: 1,
          source: { propertyAlias: 'demo-2', pendingItemId: other, containerVersionId: '8' },
        })
      ).rejects.toThrow(/otra versión/);
      expect(browser_run_qa_suite).toHaveBeenCalledTimes(1);
      expect((await getPendingItem(own)).qaStatus).toBe('pending');
    });

    it('antes de la prueba: no usa el evento del constructor si ya no es el que se aprobó', async () => {
      const { own, other } = await pair();
      await updatePendingItemQaResult(other, 'approved', null, 'huella anterior');
      await expect(
        runQaCycleForItem({
          propertyAlias: 'demo',
          pendingItemId: own,
          containerVersionId: '8',
          attempt: 1,
          source: { propertyAlias: 'demo-2', pendingItemId: other, containerVersionId: '8' },
        })
      ).rejects.toThrow(/cambió después de su prueba/);
      expect(browser_run_qa_suite).not.toHaveBeenCalled();
    });
  });

  describe('QA cruzado (pairedItem presente)', () => {
    it('liga el environment de las 2 propiedades, corre runPairedQaSuite (no browser_run_qa_suite) y persiste los 2 pending items', async () => {
      const emitter = await registerPendingItem(
        'demo',
        'ws-1',
        { entityType: 'tag', entityId: 'tag-1', entityName: '[Agent] Custom HTML' },
        qaSpec
      );
      const receiver = await registerPendingItem(
        'demo-2',
        'ws-2',
        { entityType: 'tag', entityId: 'tag-2', entityName: '[Agent] GA4' },
        qaSpec
      );
      await recordEventContract({
        eventName: 'generate_lead',
        emitterProperty: 'demo',
        emitterItemId: emitter.id,
        receiverProperty: 'demo-2',
        receiverItemId: receiver.id,
        parametersSchema: {},
        mechanism: 'dataLayer',
      });

      vi.mocked(runPairedQaSuite).mockResolvedValueOnce([
        {
          itemId: emitter.id,
          sessionId: 's-shared',
          passed: true,
          expectedEvent: 'generate_lead',
          observedDataLayer: [{ event: 'generate_lead' }],
        },
        {
          itemId: receiver.id,
          sessionId: 's-shared',
          passed: true,
          expectedEvent: 'generate_lead',
          observedDataLayer: [{ event: 'generate_lead' }],
        },
      ]);

      const outcome = await runQaCycleForItem({
        propertyAlias: 'demo',
        pendingItemId: emitter.id,
        containerVersionId: 'v-emitter',
        attempt: 1,
        pairedItem: { propertyAlias: 'demo-2', pendingItemId: receiver.id, containerVersionId: 'v-receiver' },
      });

      expect(gtm_bind_qa_environment).toHaveBeenCalledWith('demo', 'v-emitter');
      expect(gtm_bind_qa_environment).toHaveBeenCalledWith('demo-2', 'v-receiver');
      expect(resolveContainerPublicId).toHaveBeenCalledWith('demo');
      expect(resolveContainerPublicId).toHaveBeenCalledWith('demo-2');
      expect(browser_run_qa_suite).not.toHaveBeenCalled();
      expect(runPairedQaSuite).toHaveBeenCalledWith(
        expect.objectContaining({
          containerConfigs: {
            'GTM-DEMO': { environmentId: 'env-1', authorizationCode: 'auth-1' },
            'GTM-DEMO-2': { environmentId: 'env-1', authorizationCode: 'auth-1' },
          },
          emitter: expect.objectContaining({ itemId: emitter.id, expectedEvent: 'generate_lead' }),
          receiver: expect.objectContaining({ itemId: receiver.id, expectedEvent: 'generate_lead' }),
        })
      );

      expect(outcome.classification.action).toBe('approved');
      const persistedEmitter = await getPendingItem(emitter.id);
      const persistedReceiver = await getPendingItem(receiver.id);
      expect(persistedEmitter.qaStatus).toBe('approved');
      expect(persistedReceiver.qaStatus).toBe('approved');
    });

    it.each([
      ['el mismo evento', 'button_click', true],
      ['otro evento', 'generate_lead', false],
    ])(
      'el receptor sin eventConfig busca el evento del SDK con la configuración del emisor solo si espera %s',
      async (_case, expectedEvent, inherits) => {
        const eventConfig = { id: 'x', name: 'button_click', trigger: 'click' };
        const emitter = await registerPendingItem(
          'demo',
          'ws-1',
          { entityType: 'tag', entityId: 'tag-1', entityName: 'Evento' },
          { ...qaSpec, expectedEvent: 'button_click', eventConfig }
        );
        const receiver = await registerPendingItem(
          'demo-2',
          'ws-2',
          { entityType: 'tag', entityId: 'tag-2', entityName: 'GA4' },
          { ...qaSpec, expectedEvent, eventConfig: undefined }
        );
        await recordEventContract({
          eventName: 'button_click',
          emitterProperty: 'demo',
          emitterItemId: emitter.id,
          receiverProperty: 'demo-2',
          receiverItemId: receiver.id,
          parametersSchema: {},
          mechanism: 'dataLayer',
        });
        const passed = { sessionId: 's', passed: true, expectedEvent: 'button_click', observedDataLayer: [] };
        vi.mocked(runPairedQaSuite).mockResolvedValueOnce([
          { ...passed, itemId: emitter.id },
          { ...passed, itemId: receiver.id },
        ]);

        await runQaCycleForItem({
          propertyAlias: 'demo',
          pendingItemId: emitter.id,
          containerVersionId: 'v-emitter',
          attempt: 1,
          pairedItem: { propertyAlias: 'demo-2', pendingItemId: receiver.id, containerVersionId: 'v-receiver' },
        });

        expect(vi.mocked(runPairedQaSuite).mock.lastCall![0].receiver.eventConfig).toEqual(
          inherits ? eventConfig : undefined
        );
      }
    );

    it('cuando el receptor dispara la corrida, igual identifica al emisor real del contrato y devuelve el resultado del receptor como primario', async () => {
      const emitter = await registerPendingItem(
        'demo',
        'ws-1',
        { entityType: 'tag', entityId: 'tag-1', entityName: '[Agent] Custom HTML' },
        qaSpec
      );
      const receiver = await registerPendingItem(
        'demo-2',
        'ws-2',
        { entityType: 'tag', entityId: 'tag-2', entityName: '[Agent] GA4' },
        qaSpec
      );
      await recordEventContract({
        eventName: 'generate_lead',
        emitterProperty: 'demo',
        emitterItemId: emitter.id,
        receiverProperty: 'demo-2',
        receiverItemId: receiver.id,
        parametersSchema: {},
        mechanism: 'dataLayer',
      });

      vi.mocked(runPairedQaSuite).mockResolvedValueOnce([
        {
          itemId: emitter.id,
          sessionId: 's-shared',
          passed: true,
          expectedEvent: 'generate_lead',
          observedDataLayer: [],
        },
        {
          itemId: receiver.id,
          sessionId: 's-shared',
          passed: false,
          expectedEvent: 'generate_lead',
          observedDataLayer: [],
          error: 'waiting for selector failed: timeout',
        },
      ]);

      const outcome = await runQaCycleForItem({
        propertyAlias: 'demo-2',
        pendingItemId: receiver.id,
        containerVersionId: 'v-receiver',
        attempt: 1,
        pairedItem: { propertyAlias: 'demo', pendingItemId: emitter.id, containerVersionId: 'v-emitter' },
      });

      // El resultado primario es el del item que disparó ESTA invocación (el receptor).
      expect(outcome.result.itemId).toBe(receiver.id);
      expect(outcome.classification.action).toBe('retry');

      const persistedEmitter = await getPendingItem(emitter.id);
      const persistedReceiver = await getPendingItem(receiver.id);
      expect(persistedEmitter.qaStatus).toBe('approved');
      expect(persistedReceiver.qaStatus).toBe('pending');
    });

    it('lanza AppError si no hay contrato confirmado para el pending_item con pairedItem', async () => {
      const emitter = await registerPendingItem(
        'demo',
        'ws-1',
        { entityType: 'tag', entityId: 'tag-1', entityName: '[Agent] Custom HTML' },
        qaSpec
      );
      const receiver = await registerPendingItem(
        'demo-2',
        'ws-2',
        { entityType: 'tag', entityId: 'tag-2', entityName: '[Agent] GA4' },
        qaSpec
      );

      await expect(
        runQaCycleForItem({
          propertyAlias: 'demo',
          pendingItemId: emitter.id,
          containerVersionId: 'v-emitter',
          attempt: 1,
          pairedItem: { propertyAlias: 'demo-2', pendingItemId: receiver.id, containerVersionId: 'v-receiver' },
        })
      ).rejects.toThrow(/No está confirmado qué propiedad crea/);
    });
  });
});
