/**
 * Test end-to-end del servidor MCP: conecta un Client real del SDK contra
 * el servidor vía el transporte in-memory oficial (mismo mecanismo que
 * stdio, sin tocar procesos ni red) y llama a las tools tal como lo haría
 * el AI SDK del lado del modelo. Las herramientas gtm_* / browser_* en sí se
 * mockean — su comportamiento real ya está cubierto en gtm.client.test.ts /
 * attribution.test.ts / find-entity.test.ts / environments.test.ts /
 * browser.runner.test.ts.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';

vi.mock('../src/mcp/tools/gtm.tools.js', () => ({
  gtm_list_workspace_elements: vi.fn(),
  gtm_scan_existing_container: vi.fn(),
  gtm_get_or_create_active_workspace: vi.fn(async () => ({ workspaceId: 'ws-1' })),
  gtm_create_isolated_workspace: vi.fn(async () => ({ workspaceId: 'ws-aislado' })),
  gtm_find_entity_by_name: vi.fn(),
  gtm_create_trigger: vi.fn(),
  gtm_update_trigger: vi.fn(async () => ({ entityType: 'trigger', entityId: 'trg-1', name: '[Agent] Clic CTA' })),
  gtm_enable_built_in_variables: vi.fn(async () => ({ enabled: ['clickText'], alreadyEnabled: [] })),
  gtm_detect_tagging_style: vi.fn(async () => ({ suggestedStyles: ['native'], allowedStyles: ['sdk'] })),
  gtm_create_tag: vi.fn(),
  gtm_update_tag: vi.fn(),
  gtm_delete_tag: vi.fn(async () => undefined),
  gtm_delete_trigger: vi.fn(async () => undefined),
  gtm_delete_variable: vi.fn(async () => undefined),
  gtm_pause_tag: vi.fn(async () => undefined),
  gtm_unpause_tag: vi.fn(async () => undefined),
  gtm_adopt_entity: vi.fn(async () => undefined),
  gtm_ensure_tracking_sdk_installed: vi.fn(async () => ({ installed: true, alreadyExisted: false, tagId: 'tag-sdk' })),
  gtm_quick_preview_check: vi.fn(async () => ({
    compilerError: false,
    syncStatus: { mergeConflict: false, syncError: false },
  })),
  gtm_bind_qa_environment: vi.fn(async () => ({ environmentId: 'env-1', authorizationCode: 'auth-1' })),
  gtm_validate_custom_html: vi.fn(async () => ({ valid: true, errors: [], warnings: [] })),
  gtm_register_pending_item: vi.fn(async () => undefined),
  gtm_create_version: vi.fn(async () => ({ containerVersionId: 'v1' })),
  gtm_delete_version: vi.fn(async () => undefined),
  gtm_cleanup_discarded_versions: vi.fn(async () => undefined),
  gtm_publish_version: vi.fn(async () => ({ published: true })),
  gtm_rollback_to_version: vi.fn(async () => ({ published: true })),
  gtm_export_catalog: vi.fn(async () => ({ fileUrl: '/exports/catalogo-demo.xlsx' })),
  gtm_query_catalog: vi.fn(async () => [{ eventName: 'generate_lead', propertyAlias: 'demo', status: 'active' }]),
  gtm_get_workspace_status: vi.fn(async () => ({ inSync: true, conflicts: [] })),
  gtm_sync_workspace: vi.fn(async () => ({ synced: true, remainingConflicts: [] })),
  gtm_resolve_conflict: vi.fn(async () => undefined),
}));

vi.mock('../src/mcp/tools/browser.tools.js', () => ({
  browser_run_qa_suite: vi.fn(async () => []),
  browser_preview_event_config: vi.fn(async () => ({
    itemId: 'event-config-preview',
    sessionId: 'session-preview-1',
    passed: true,
    expectedEvent: 'generate_lead',
    observedDataLayer: [{ event: 'generate_lead' }],
  })),
  browser_find_element: vi.fn(async () => ({ sessionId: 'session-1', exactMatch: null, similarMatches: [] })),
  browser_get_datalayer: vi.fn(async () => []),
  browser_get_network_calls: vi.fn(async () => []),
  browser_screenshot: vi.fn(async () => ({ path: '/tmp/x.png' })),
  browser_request_manual_pick: vi.fn(async () => ({ pickId: 'pick-1', link: 'https://ejemplo.com/?tracker_pick=pick-1' })),
}));

const { GTM_TOOL_NAMES, BROWSER_TOOL_NAMES, createGtmMcpServer } = await import('../src/mcp/server.js');
const gtmTools = await import('../src/mcp/tools/gtm.tools.js');
const browserTools = await import('../src/mcp/tools/browser.tools.js');

async function connectedClient() {
  const server = createGtmMcpServer();
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test-client', version: '0.0.0' });
  await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
  return client;
}

describe('gtm mcp server', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('expone exactamente las herramientas gtm_* y browser_* de Fase 1/2/3 (API.md)', async () => {
    const client = await connectedClient();
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([...GTM_TOOL_NAMES, ...BROWSER_TOOL_NAMES].sort());
  });

  it('ejecuta gtm_get_or_create_active_workspace y devuelve el resultado como texto', async () => {
    const client = await connectedClient();

    const result = await client.callTool({
      name: 'gtm_get_or_create_active_workspace',
      arguments: { propertyAlias: 'demo' },
    });

    expect(gtmTools.gtm_get_or_create_active_workspace).toHaveBeenCalledWith('demo', undefined);
    expect(result.isError).toBeFalsy();
    const [content] = result.content as Array<{ type: string; text: string }>;
    expect(JSON.parse(content.text)).toEqual({ workspaceId: 'ws-1' });
  });

  it('ejecuta gtm_ensure_tracking_sdk_installed y devuelve el resultado como texto', async () => {
    const client = await connectedClient();

    const result = await client.callTool({
      name: 'gtm_ensure_tracking_sdk_installed',
      arguments: { propertyAlias: 'demo', workspaceId: 'ws-1' },
    });

    expect(gtmTools.gtm_ensure_tracking_sdk_installed).toHaveBeenCalledWith('demo', 'ws-1', undefined);
    expect(result.isError).toBeFalsy();
    const [content] = result.content as Array<{ type: string; text: string }>;
    expect(JSON.parse(content.text)).toEqual({ installed: true, alreadyExisted: false, tagId: 'tag-sdk' });
  });

  it('estilo nativo: gtm_create_trigger acepta un activador de clic con selector y la edición, las integradas y la detección llegan a su herramienta', async () => {
    const client = await connectedClient();
    const filter = [
      {
        type: 'cssSelector',
        parameter: [
          { type: 'template', key: 'arg0', value: '{{Click Element}}' },
          { type: 'template', key: 'arg1', value: '#cta' },
        ],
      },
    ];

    vi.mocked(gtmTools.gtm_create_trigger).mockResolvedValueOnce({ entityType: 'trigger', entityId: 'trg-1', name: '[Agent] Clic CTA' } as never);
    const created = await client.callTool({
      name: 'gtm_create_trigger',
      arguments: { propertyAlias: 'demo', workspaceId: 'ws-1', config: { name: 'Clic CTA', type: 'linkClick', filter, waitForTags: true } },
    });
    expect(created.isError).toBeFalsy();
    expect(gtmTools.gtm_create_trigger).toHaveBeenCalledWith(
      'demo',
      'ws-1',
      { name: 'Clic CTA', type: 'linkClick', filter, waitForTags: true },
      undefined
    );

    await client.callTool({
      name: 'gtm_update_trigger',
      arguments: { propertyAlias: 'demo', workspaceId: 'ws-1', triggerId: 'trg-1', patch: { scrollDepth: { verticalPercentages: [50] } } },
    });
    expect(gtmTools.gtm_update_trigger).toHaveBeenCalledWith('demo', 'ws-1', 'trg-1', { scrollDepth: { verticalPercentages: [50] } }, undefined);

    await client.callTool({ name: 'gtm_enable_built_in_variables', arguments: { propertyAlias: 'demo', workspaceId: 'ws-1', types: ['Click Text'] } });
    expect(gtmTools.gtm_enable_built_in_variables).toHaveBeenCalledWith('demo', 'ws-1', ['Click Text'], undefined);

    const detected = await client.callTool({ name: 'gtm_detect_tagging_style', arguments: { propertyAlias: 'demo' } });
    const [content] = detected.content as Array<{ type: string; text: string }>;
    expect(JSON.parse(content.text)).toEqual({ suggestedStyles: ['native'], allowedStyles: ['sdk'] });
  });

  it('gtm_enable_built_in_variables rechaza una lista vacía antes de llegar a la herramienta', async () => {
    const client = await connectedClient();
    const result = await client.callTool({ name: 'gtm_enable_built_in_variables', arguments: { propertyAlias: 'demo', workspaceId: 'ws-1', types: [] } });
    expect(result.isError).toBe(true);
    expect(gtmTools.gtm_enable_built_in_variables).not.toHaveBeenCalled();
  });

  it('devuelve isError:true (sin tirar abajo la conexión) cuando la herramienta lanza AppError', async () => {
    const { AppError } = await import('../src/lib/errors.js');
    vi.mocked(gtmTools.gtm_scan_existing_container).mockRejectedValueOnce(
      new AppError('GTM_NOT_FOUND', 'Propiedad GTM desconocida: "no-existe"')
    );
    const client = await connectedClient();

    const result = await client.callTool({
      name: 'gtm_scan_existing_container',
      arguments: { propertyAlias: 'no-existe' },
    });

    expect(result.isError).toBe(true);
    const [content] = result.content as Array<{ type: string; text: string }>;
    expect(content.text).toContain('Propiedad GTM desconocida');
  });

  it('ejecuta gtm_bind_qa_environment con propertyAlias y containerVersionId', async () => {
    const client = await connectedClient();

    const result = await client.callTool({
      name: 'gtm_bind_qa_environment',
      arguments: { propertyAlias: 'demo', containerVersionId: 'v1' },
    });

    expect(gtmTools.gtm_bind_qa_environment).toHaveBeenCalledWith('demo', 'v1', undefined);
    expect(result.isError).toBeFalsy();
  });

  it('ejecuta browser_run_qa_suite con la config completa, incluyendo items e interacciones', async () => {
    const client = await connectedClient();
    const config = {
      baseUrl: 'https://ejemplo.com',
      authorizationCode: 'auth-1',
      environmentId: 'env-1',
      items: [
        { itemId: 'item-1', interactions: [{ type: 'click', selector: '#btn' }], expectedEvent: 'generate_lead' },
      ],
    };

    const result = await client.callTool({ name: 'browser_run_qa_suite', arguments: config });

    expect(browserTools.browser_run_qa_suite).toHaveBeenCalledWith(expect.objectContaining(config));
    expect(result.isError).toBeFalsy();
  });

  it('ejecuta browser_preview_event_config (Preview 1, sin authorizationCode/environmentId) y devuelve el resultado', async () => {
    const client = await connectedClient();
    const eventConfig = { id: 'evt-1', name: 'test click', trigger: 'click', selector: '#btn-demo' };

    const result = await client.callTool({
      name: 'browser_preview_event_config',
      arguments: {
        baseUrl: 'https://ejemplo.com',
        eventConfig,
        interactions: [{ type: 'click', selector: '#btn-demo' }],
        expectedEvent: 'generate_lead',
      },
    });

    expect(browserTools.browser_preview_event_config).toHaveBeenCalledWith(
      'https://ejemplo.com',
      eventConfig,
      [{ type: 'click', selector: '#btn-demo' }],
      'generate_lead'
    );
    expect(result.isError).toBeFalsy();
    const [content] = result.content as Array<{ type: string; text: string }>;
    expect(JSON.parse(content.text)).toMatchObject({ passed: true, expectedEvent: 'generate_lead' });
  });

  it('ejecuta browser_find_element (mode: single, default) con baseUrl y description', async () => {
    const client = await connectedClient();

    const result = await client.callTool({
      name: 'browser_find_element',
      arguments: { baseUrl: 'https://ejemplo.com', description: 'el botón de Cotizar' },
    });

    expect(browserTools.browser_find_element).toHaveBeenCalledWith(
      'https://ejemplo.com',
      'el botón de Cotizar',
      undefined
    );
    expect(result.isError).toBeFalsy();
    const [content] = result.content as Array<{ type: string; text: string }>;
    expect(JSON.parse(content.text)).toEqual({ sessionId: 'session-1', exactMatch: null, similarMatches: [] });
  });

  it('ejecuta browser_find_element con mode: pattern', async () => {
    const client = await connectedClient();

    const result = await client.callTool({
      name: 'browser_find_element',
      arguments: { baseUrl: 'https://ejemplo.com', description: 'todos los productos', mode: 'pattern' },
    });

    expect(browserTools.browser_find_element).toHaveBeenCalledWith(
      'https://ejemplo.com',
      'todos los productos',
      'pattern'
    );
    expect(result.isError).toBeFalsy();
  });

  it('ejecuta browser_request_manual_pick — requestedBy llega undefined→"" cuando el "modelo" no lo manda (el gate real que lo sobrescribe vive en ai/chat.ts, no acá)', async () => {
    const client = await connectedClient();

    const result = await client.callTool({
      name: 'browser_request_manual_pick',
      arguments: {
        propertyAlias: 'demo',
        baseUrl: 'https://ejemplo.com',
        triggerType: 'click',
        purpose: 'discover',
      },
    });

    expect(browserTools.browser_request_manual_pick).toHaveBeenCalledWith(
      'demo',
      'https://ejemplo.com',
      'click',
      'discover',
      undefined,
      ''
    );
    expect(result.isError).toBeFalsy();
    const [content] = result.content as Array<{ type: string; text: string }>;
    expect(JSON.parse(content.text)).toEqual({ pickId: 'pick-1', link: 'https://ejemplo.com/?tracker_pick=pick-1' });
  });

  it('ejecuta gtm_register_pending_item con entity y qaSpec completos', async () => {
    const client = await connectedClient();
    const entity = { entityType: 'trigger' as const, entityId: 't1', entityName: '[Agent] click' };
    const qaSpec = {
      baseUrl: 'https://ejemplo.com',
      interactions: [{ type: 'click', selector: '#btn' }],
      expectedEvent: 'generate_lead',
    };

    const result = await client.callTool({
      name: 'gtm_register_pending_item',
      arguments: { propertyAlias: 'demo', workspaceId: 'ws-1', entity, qaSpec },
    });

    expect(gtmTools.gtm_register_pending_item).toHaveBeenCalledWith(
      'demo',
      'ws-1',
      entity,
      qaSpec,
      undefined,
      undefined,
      undefined
    );
    expect(result.isError).toBeFalsy();
  });

  it('ejecuta gtm_register_pending_item con qaSpec.eventConfig (Preview 1 manual, ARCHITECTURE.md 7.8/7.9)', async () => {
    const client = await connectedClient();
    const entity = { entityType: 'tag' as const, entityId: 'tag1', entityName: '[Agent] click' };
    const qaSpec = {
      baseUrl: 'https://ejemplo.com',
      interactions: [{ type: 'click', selector: '#btn' }],
      expectedEvent: 'generate_lead',
      eventConfig: { id: 'evt-1', name: 'click en demo', trigger: 'click', selector: '#btn' },
    };

    const result = await client.callTool({
      name: 'gtm_register_pending_item',
      arguments: { propertyAlias: 'demo', workspaceId: 'ws-1', entity, qaSpec },
    });

    expect(gtmTools.gtm_register_pending_item).toHaveBeenCalledWith(
      'demo',
      'ws-1',
      entity,
      qaSpec,
      undefined,
      undefined,
      undefined
    );
    expect(result.isError).toBeFalsy();
  });

  it('ejecuta gtm_register_pending_item pasando parameterDescriptions tal cual llega', async () => {
    const client = await connectedClient();
    const entity = { entityType: 'tag' as const, entityId: 'tag1', entityName: '[Agent] GA4 - purchase' };
    const qaSpec = { baseUrl: 'https://ejemplo.com', interactions: [], expectedEvent: 'purchase' };
    const parameterDescriptions = { currency: 'Moneda de la compra.' };

    const result = await client.callTool({
      name: 'gtm_register_pending_item',
      arguments: { propertyAlias: 'demo', workspaceId: 'ws-1', entity, qaSpec, parameterDescriptions },
    });

    expect(gtmTools.gtm_register_pending_item).toHaveBeenCalledWith(
      'demo',
      'ws-1',
      entity,
      qaSpec,
      parameterDescriptions,
      undefined,
      undefined
    );
    expect(result.isError).toBeFalsy();
  });

  it('ejecuta gtm_register_pending_item reenviando discoverySessionId/discoveryPickId al tool real', async () => {
    const client = await connectedClient();
    const entity = { entityType: 'tag' as const, entityId: 'tag1', entityName: '[Agent] click' };
    const qaSpec = { baseUrl: 'https://ejemplo.com', interactions: [], expectedEvent: 'click' };

    await client.callTool({
      name: 'gtm_register_pending_item',
      arguments: {
        propertyAlias: 'demo',
        workspaceId: 'ws-1',
        entity,
        qaSpec,
        discoverySessionId: 'session-1',
        discoveryPickId: 'pick-1',
      },
    });

    expect(gtmTools.gtm_register_pending_item).toHaveBeenCalledWith(
      'demo',
      'ws-1',
      entity,
      qaSpec,
      undefined,
      'session-1',
      'pick-1'
    );
  });

  it('ejecuta gtm_create_version y devuelve containerVersionId', async () => {
    const client = await connectedClient();

    const result = await client.callTool({
      name: 'gtm_create_version',
      arguments: { propertyAlias: 'demo', workspaceId: 'ws-1', name: 'agent-qa-123' },
    });

    expect(gtmTools.gtm_create_version).toHaveBeenCalledWith('demo', 'ws-1', 'agent-qa-123', undefined);
    expect(result.isError).toBeFalsy();
  });

  it('ejecuta gtm_publish_version pasando el approvalRecordId tal cual llega, sin tocarlo', async () => {
    const client = await connectedClient();

    const result = await client.callTool({
      name: 'gtm_publish_version',
      arguments: { propertyAlias: 'demo', containerVersionId: 'v1', approvalRecordId: 'appr-1' },
    });

    expect(gtmTools.gtm_publish_version).toHaveBeenCalledWith('demo', 'v1', 'appr-1');
    expect(result.isError).toBeFalsy();
  });

  it('devuelve isError:true si gtm_publish_version rechaza la verificación de approvalRecordId', async () => {
    const { AppError } = await import('../src/lib/errors.js');
    vi.mocked(gtmTools.gtm_publish_version).mockRejectedValueOnce(
      new AppError('VALIDATION_ERROR', 'approvalRecordId desconocido: "falso"')
    );
    const client = await connectedClient();

    const result = await client.callTool({
      name: 'gtm_publish_version',
      arguments: { propertyAlias: 'demo', containerVersionId: 'v1', approvalRecordId: 'falso' },
    });

    expect(result.isError).toBe(true);
    const [content] = result.content as Array<{ type: string; text: string }>;
    expect(content.text).toContain('approvalRecordId desconocido');
  });

  it('ejecuta gtm_rollback_to_version con targetVersionId y approvalRecordId', async () => {
    const client = await connectedClient();

    await client.callTool({
      name: 'gtm_rollback_to_version',
      arguments: { propertyAlias: 'demo', targetVersionId: 'v-old', approvalRecordId: 'appr-2' },
    });

    expect(gtmTools.gtm_rollback_to_version).toHaveBeenCalledWith('demo', 'v-old', 'appr-2');
  });

  it('ejecuta gtm_export_catalog con filtros y formato', async () => {
    const client = await connectedClient();

    const result = await client.callTool({
      name: 'gtm_export_catalog',
      arguments: { filters: { propertyAlias: 'demo', status: 'active' }, format: 'xlsx' },
    });

    expect(gtmTools.gtm_export_catalog).toHaveBeenCalledWith({ propertyAlias: 'demo', status: 'active' }, 'xlsx');
    expect(result.isError).toBeFalsy();
  });

  it('ejecuta gtm_query_catalog con filtros, sin generar un archivo (REQUIREMENTS.md 16.7)', async () => {
    const client = await connectedClient();

    const result = await client.callTool({
      name: 'gtm_query_catalog',
      arguments: { filters: { propertyAlias: 'demo', search: 'lead' } },
    });

    expect(gtmTools.gtm_query_catalog).toHaveBeenCalledWith({ propertyAlias: 'demo', search: 'lead' });
    expect(result.isError).toBeFalsy();
  });

  it('ejecuta browser_get_network_calls con sessionId y filter', async () => {
    const client = await connectedClient();

    await client.callTool({ name: 'browser_get_network_calls', arguments: { sessionId: 's1', filter: 'gtm.js' } });

    expect(browserTools.browser_get_network_calls).toHaveBeenCalledWith('s1', 'gtm.js');
  });

  it('ejecuta gtm_resolve_conflict con entityId y favor', async () => {
    const client = await connectedClient();

    const result = await client.callTool({
      name: 'gtm_resolve_conflict',
      arguments: { propertyAlias: 'demo', workspaceId: 'ws-1', entityId: 't1', favor: 'workspace' },
    });

    expect(gtmTools.gtm_resolve_conflict).toHaveBeenCalledWith('demo', 'ws-1', 't1', 'workspace', undefined);
    expect(result.isError).toBeFalsy();
  });

  it('ejecuta gtm_get_workspace_status y gtm_sync_workspace', async () => {
    const client = await connectedClient();

    await client.callTool({
      name: 'gtm_get_workspace_status',
      arguments: { propertyAlias: 'demo', workspaceId: 'ws-1' },
    });
    await client.callTool({ name: 'gtm_sync_workspace', arguments: { propertyAlias: 'demo', workspaceId: 'ws-1' } });

    expect(gtmTools.gtm_get_workspace_status).toHaveBeenCalledWith('demo', 'ws-1', undefined);
    expect(gtmTools.gtm_sync_workspace).toHaveBeenCalledWith('demo', 'ws-1', undefined);
  });

  it('ejecuta gtm_create_isolated_workspace con name y reason', async () => {
    const client = await connectedClient();

    const result = await client.callTool({
      name: 'gtm_create_isolated_workspace',
      arguments: { propertyAlias: 'demo', name: 'Cambio urgente', reason: 'lo pidió marketing' },
    });

    expect(gtmTools.gtm_create_isolated_workspace).toHaveBeenCalledWith(
      'demo',
      'Cambio urgente',
      'lo pidió marketing',
      undefined
    );
    expect(result.isError).toBeFalsy();
  });

  it('ejecuta gtm_pause_tag y gtm_unpause_tag', async () => {
    const client = await connectedClient();

    await client.callTool({
      name: 'gtm_pause_tag',
      arguments: { propertyAlias: 'demo', workspaceId: 'ws-1', tagId: 't1', reason: 'no pasó QA tras 3 intentos' },
    });
    await client.callTool({
      name: 'gtm_unpause_tag',
      arguments: { propertyAlias: 'demo', workspaceId: 'ws-1', tagId: 't1' },
    });

    expect(gtmTools.gtm_pause_tag).toHaveBeenCalledWith('demo', 'ws-1', 't1', 'no pasó QA tras 3 intentos', undefined);
    expect(gtmTools.gtm_unpause_tag).toHaveBeenCalledWith('demo', 'ws-1', 't1', undefined);
  });

  it('propaga el campo credential tal cual llega hasta la función de la tool — el server MCP no lo interpreta, solo lo pasa (la resolución/sobrescritura real es responsabilidad de src/ai/chat.ts)', async () => {
    const client = await connectedClient();
    const credential = { source: 'oauth' as const, accessToken: 'fake-oauth-token', accountId: 'acc-fake' };

    await client.callTool({
      name: 'gtm_get_or_create_active_workspace',
      arguments: { propertyAlias: 'demo', credential },
    });

    expect(gtmTools.gtm_get_or_create_active_workspace).toHaveBeenCalledWith('demo', credential);
  });
});
