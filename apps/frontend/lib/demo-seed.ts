/**
 * Datos iniciales del modo de demostración.
 */
import type { CatalogRow, ContainerState, DiscoveredEntity, EventContract, GtmEntity, GtmProperty, ModelConfigView, NotificationPreferences, PendingItem, PropertyAccessGrant, PublishHistoryEntry, QaResult, Rejection, Workspace } from './types';
import type { TagPlacementPolicy } from '../hooks/use-tag-placement-policy';
import type { ContainerRoleRecord } from '../hooks/use-container-role';
import type { KnowledgeEventProtectionLevel, ParameterType } from '../hooks/use-knowledge';
import type { Ga4LinkState } from '../hooks/use-ga4-monitoring';

export const DEMO_ALIAS_PRINCIPAL = 'tienda-online';

export const DEMO_ALIAS_LANDING = 'landing-campanas';

export const DEMO_WORKSPACE_ID = 'ws-demo-1';

export interface DemoState {
  properties: GtmProperty[];
  workspaces: Record<string, Workspace[]>;
  pendingItems: Record<string, PendingItem[]>;
  publishHistory: Record<string, PublishHistoryEntry[]>;
  catalogRows: CatalogRow[];
  qaResults: Record<string, QaResult>;
  eventContracts: Record<string, EventContract[]>;
  rejections: Record<string, Rejection[]>;
  modelConfig: ModelConfigView;
  notificationPreferences: NotificationPreferences | null;
  accessGrants: Record<string, PropertyAccessGrant[]>;
  liveContainers: Record<string, ContainerState>;
  workspaceContainers: Record<string, ContainerState>;
  // Pila de estados "live" previos por alias: publicar empuja, rollback revierte.
  liveHistory: Record<string, ContainerState[]>;
  // Propiedades desconectadas (POST /properties/:alias/disconnect) — se
  // conservan con su registro completo para que reconectar (espejo de
  // src/gtm/routes.ts) las devuelva tal cual, sin borrar el estado del alias.
  disconnectedProperties: GtmProperty[];
  // Versión de contenedor que representa el "live" actual por alias, más su
  // pila de versiones previas (paralela a `liveHistory`) — el sandbox necesita
  // saber de QUÉ versión se hace rollback (rolledBackFromVersionId) y a qué
  // versión queda viviendo cada fila activa, igual que producción.
  liveVersionIds: Record<string, string>;
  liveVersionHistory: Record<string, string[]>;
  /**
   * PLAN carpeta GTM Tracking Agent + Sincronizar — lo que "Sincronizar" encuentra en la
   * carpeta del agente sin gestionar todavía. Modelado aparte de
   * `workspaceContainers` a propósito: no hace falta simular la API de
   * carpetas de GTM completa para la demo, alcanza con esta lista dedicada
   * que /folder-sync/adopt va vaciando fila por fila.
   */
  unmanagedAgentEntities: Record<string, DiscoveredEntity[]>;
  /** GET/PUT /organizations/active/tag-placement-policy — `null` = todavía nunca se configuró (equivale a 'independent', mismo default que src/gtm/tag-placement-policy.ts). */
  tagPlacementPolicy: TagPlacementPolicy | null;
  /**
   * Knowledge (ver ARCHITECTURE.md 12.6/12.7) — vocabulario GLOBAL de la
   * organización. Ya NO arranca vacío: toda organización real se siembra
   * automáticamente con la guía completa de eventos al crearse
   * (`gtm/knowledge-seed.ts`, 55 eventos/32 parámetros) — este estado inicial
   * trae solo una muestra chica representativa (ver `INITIAL_STATE` más
   * abajo), NUNCA el seed completo: duplicar 55+32 entradas a mano en este
   * archivo (el frontend no depende del backend, no hay paquete
   * compartido) sería un riesgo real de desincronización para un dato
   * puramente ilustrativo de sandbox. Guardado como 3 listas planas, espejo
   * exacto de `knowledge_events`/`knowledge_parameters`/
   * `knowledge_event_parameters` (`gtm/knowledge.ts`): la respuesta de
   * `GET .../knowledge` se arma uniendo las 3 en el momento, nunca se
   * persiste el resultado ya unido.
   */
  knowledgeEvents: Array<{
    id: string;
    name: string;
    description: string;
    protectionLevel: KnowledgeEventProtectionLevel;
  }>;
  knowledgeParameters: Array<{ id: string; name: string; description: string; type: ParameterType | null }>;
  // `isOptional` es del PAR evento-parámetro (nunca del parámetro en
  // general) — mismo criterio que `knowledge_event_parameters.is_optional`
  // en el backend real (ver gtm/knowledge.ts). Es también la base de
  // `protectedForEcommerce`: protegido = obligatorio (isOptional: false) en
  // al menos un evento 'ecommerce', nunca una lista de nombres fija.
  knowledgeEventParameterLinks: Array<{ eventId: string; parameterId: string; isOptional: boolean }>;
  /**
   * GET/POST/DELETE /organizations/:id/deletion-status|deletion-request —
   * Fase 3 de la auditoría del sandbox. `null` = sin pedido de eliminación
   * en curso (default). El sandbox no distingue organizaciones reales por
   * id (un solo estado compartido, igual que `tagPlacementPolicy`) — pedir
   * la eliminación desconecta las propiedades de la demo, espejo real de
   * src/auth/organization-deletion.ts (nunca reconecta al cancelar).
   */
  organizationDeletionRequest: { requestedAt: string } | null;
  /**
   * Vínculo GTM↔GA4 del Monitoreo (GAP-1 del plan) — espejo mínimo de
   * `ga4_property_mappings` (ga4/property-mapping.ts): solo el estado del
   * vínculo y cuándo coleccionó el collector por última vez (para computar
   * `collectorStale`), nunca el pipeline. Una propiedad sin mapeo acá = "sin
   * configurar": `null` en health y omitida del overview, mismo criterio que
   * el backend real.
   */
  ga4Mappings: Record<string, { state: Ga4LinkState; lastCollectedAt: string }>;
  /**
   * "Verificar SDK" — qué propiedades ya instalaron/publicaron el SDK en
   * este sandbox (pedido explícito: el badge "Instalado"/"No instalado"
   * necesita un estado real que cambie con la acción, no un valor fijo).
   * Vacío al sembrar (ninguna propiedad demo lo tiene todavía) — se agrega
   * el alias acá cuando se simula el POST.
   */
  sdkInstalledAliases: Set<string>;
  /** Rol confirmado de cada contenedor (vacío al sembrar: ninguno confirmado todavía). */
  containerRoles: Record<string, ContainerRoleRecord>;
}

export function emptyContainerState(): ContainerState {
  return { tags: [], triggers: [], variables: [] };
}

function gtmEntity(
  entityType: GtmEntity['entityType'],
  entityId: string,
  name: string,
  raw: Record<string, unknown>
): GtmEntity {
  return { entityType, entityId, name, raw };
}

function htmlRaw(content: string): Record<string, unknown> {
  return { type: 'html', parameter: [{ key: 'html', value: content }] };
}

export function seedState(): DemoState {
  const now = Date.now();
  const daysAgo = (n: number) => new Date(now - n * 24 * 60 * 60 * 1000).toISOString();

  const properties: GtmProperty[] = [
    {
      alias: DEMO_ALIAS_PRINCIPAL,
      accountId: '111222333',
      containerId: '4455667',
      credentialsRef: 'demo',
      activeWorkspaceId: DEMO_WORKSPACE_ID,
      qaEnvironmentId: 'env-demo-1',
      organizationId: null,
      containerPublicId: 'GTM-DEM0001',
      baseUrl: 'https://tienda-online.demo/',
      description: 'Tienda online de indumentaria, con carrito de compras y checkout propio.',
      taggingStyles: ['sdk'],
    },
    {
      alias: DEMO_ALIAS_LANDING,
      accountId: '111222333',
      containerId: '7788990',
      credentialsRef: 'demo',
      activeWorkspaceId: 'ws-demo-2',
      qaEnvironmentId: 'env-demo-2',
      organizationId: null,
      containerPublicId: 'GTM-DEM0002',
      baseUrl: 'https://landing-campanas.demo/',
      description: null,
      // Muestra una propiedad que etiqueta con los dos estilos (eventos del SDK y etiquetas directas).
      taggingStyles: ['sdk', 'native'],
    },
  ];

  // Cubre TODAS las situaciones que puede renderizar el panel de Pendientes:
  // los estados de QA que el backend realmente escribe (pendiente / pasó /
  // necesita revisión) — 'paused' NO es un estado de QA que exista en
  // producción, la pausa vive en `Tag.paused` (ver pending-demo-4). Solo
  // tags: las piezas (triggers/variables) no tienen QA propio; su estado
  // vive en el contexto del tag al que pertenecen.
  // Los `entityId` enganchan el badge de QA con el mismo entity en
  // Aprobación (mismo mecanismo que el backend: los badges salen de la query de
  // pending_items de cada property).
  const pendingItems: PendingItem[] = [
    {
      // Tag nuevo (added) con QA aprobado: Aprobación lo muestra "Se publicará".
      // El objetivo del demo es que la mayoría de los items pasen; los que no
      // pasan son la excepción (pending-demo-4 in_review + pausa física).
      id: 'pending-demo-1',
      workspaceId: DEMO_WORKSPACE_ID,
      entityType: 'tag',
      entityId: 'tag-demo-1',
      entityName: 'GA4 - generate_lead',
      requestedAt: daysAgo(0.2),
      qaStatus: 'approved',
      reviewedAt: daysAgo(0.15),
      qaSpec: {
        baseUrl: 'https://tienda-online.demo/contacto',
        interactions: [
          { type: 'goto', url: '/contacto' },
          { type: 'fill', selector: '#email', value: 'test@ejemplo.com' },
          { type: 'click', selector: '#enviar' },
        ],
        expectedEvent: 'generate_lead',
      },
      lastQaResult: { reason: 'El evento esperado llegó al dataLayer.' },
    },
    {
      // En revisión + pausado físicamente: el agente corrió QA, detectó el
      // fallo y pausó el tag en GTM (tag-ga4-campaign, `paused: true`). El
      // Aprobación lo muestra como "Pausado" y el detalle refleja el motivo
      // real — mismo flujo que en producción (el backend nunca escribe
      // qaStatus 'paused'; ese estado no existe como resultado de QA).
      id: 'pending-demo-4',
      workspaceId: DEMO_WORKSPACE_ID,
      entityType: 'tag',
      entityId: 'tag-ga4-campaign',
      entityName: 'GA4 - campaign_clicks',
      requestedAt: daysAgo(0.8),
      qaStatus: 'in_review',
      qaSpec: {
        baseUrl: 'https://tienda-online.demo/',
        interactions: [
          { type: 'goto', url: '/' },
          { type: 'click', selector: '.banner-campana' },
        ],
        expectedEvent: 'campaign_clicks',
      },
      // Damero real del clasificador: evento que nunca llegó, agotados los
      // reintentos → revisión humana (src/qa/failure-classifier.ts).
      lastQaResult: {
        reason: 'El evento esperado no llegó después de 3 intentos. Hace falta revisión humana.',
        error: 'misconfigured_trigger_or_dynamic_render',
      },
    },
    {
      // Tag modificado (tag-view-item cambió measurementId) con QA aprobado:
      // como la mayoría de los items del demo aprobaron, Aprobación lo muestra
      // "Se publicará" con su evidencia enganchada.
      id: 'pending-demo-7',
      workspaceId: DEMO_WORKSPACE_ID,
      entityType: 'tag',
      entityId: 'tag-view-item',
      entityName: 'GA4 - view_item',
      requestedAt: daysAgo(0.3),
      qaStatus: 'approved',
      reviewedAt: daysAgo(0.25),
      qaSpec: {
        baseUrl: 'https://tienda-online.demo/producto/123',
        interactions: [
          { type: 'goto', url: '/producto/123' },
          { type: 'wait', ms: 1000 },
        ],
        expectedEvent: 'view_item',
      },
      lastQaResult: { reason: 'El evento esperado llegó al dataLayer.' },
    },
    {
      // Tag de Custom HTML todavía sin corrida (pending) — ejercita el panel
      // "Código fuente" del modal de detalle (raw.type === 'html') y el chip
      // "Pendientes" de la tabla. Mismo entityId que el tag real del
      // workspace (tag-html-pixel) para que el badge de QA se enganche.
      id: 'pending-demo-html',
      workspaceId: DEMO_WORKSPACE_ID,
      entityType: 'tag',
      entityId: 'tag-html-pixel',
      entityName: 'Custom HTML - pixel de prueba',
      requestedAt: daysAgo(0.1),
      qaStatus: 'pending',
      qaSpec: {
        baseUrl: 'https://tienda-online.demo/',
        interactions: [{ type: 'goto', url: '/' }],
        expectedEvent: 'pixel_view',
      },
      lastQaResult: null,
    },
    {
      // Único ejemplo de `manual_required` en el seed — sin esto, el botón
      // "Abrir QA manual"/"Aprobar manualmente" (ARCHITECTURE.md 7.7/7.8/7.9)
      // era inalcanzable navegando la demo normalmente, solo se ejercitaba en
      // tests. `qaSpec.eventConfig` presente (a diferencia de pending-demo-4)
      // para que el botón de QA manual esté habilitado, no el estado "sin
      // configuración".
      id: 'pending-demo-9',
      workspaceId: DEMO_WORKSPACE_ID,
      entityType: 'tag',
      entityId: 'tag-newsletter-signup',
      entityName: 'GA4 - newsletter_signup',
      requestedAt: daysAgo(0.5),
      qaStatus: 'manual_required',
      qaSpec: {
        baseUrl: 'https://tienda-online.demo/',
        interactions: [
          { type: 'goto', url: '/' },
          { type: 'click', selector: '#suscribirme' },
        ],
        expectedEvent: 'newsletter_signup',
        eventConfig: {
          id: 'evt-newsletter-signup',
          name: 'Suscripción al newsletter',
          trigger: 'click',
          selector: '#suscribirme',
        },
      },
      // Mismo texto que devuelve classifyFailure('external_block') en el
      // backend real (src/qa/failure-classifier.ts) — no un texto inventado.
      lastQaResult: {
        reason: 'Puede haber un bloqueo externo, como un CAPTCHA o una detección de bots. Hace falta revisión humana.',
        error: 'external_block',
      },
    },
  ];

  // Fase 5 de la auditoría del sandbox: sin esto, `landing-campanas` tenía CERO
  // pending items — el diálogo "Declarar contrato de evento" (que puebla su
  // selector de item vía `usePendingItems`, ver event-contract-dialog.tsx)
  // quedaba con el selector vacío para landing en los dos sentidos, y la
  // validación nueva de emitterItemId/receiverItemId (más abajo, POST
  // /event-contracts) no tenía ningún id válido de landing contra el que
  // probarse. Mismo entityId que el único tag real del workspace de landing
  // (entity-demo-custom-html-lead, emisor del contrato ya sembrado).
  const pendingItemsLanding: PendingItem[] = [
    {
      id: 'pending-demo-landing-1',
      workspaceId: 'ws-demo-2',
      entityType: 'tag',
      entityId: 'entity-demo-custom-html-lead',
      entityName: 'Custom HTML - emitir lead_calificado',
      requestedAt: daysAgo(1.5),
      qaStatus: 'approved',
      reviewedAt: daysAgo(1.2),
      qaSpec: {
        baseUrl: 'https://landing-campanas.demo/',
        interactions: [{ type: 'click', selector: '.boton-whatsapp' }],
        expectedEvent: 'lead_calificado',
      },
      lastQaResult: { reason: 'El evento esperado llegó al dataLayer.' },
    },
  ];

  const publishHistory: PublishHistoryEntry[] = [
    {
      id: 'publish-demo-1',
      propertyAlias: DEMO_ALIAS_PRINCIPAL,
      containerVersionId: '12',
      publishedAt: daysAgo(3),
      approvedBy: 'demo@ejemplo.com',
      isRollback: false,
      rolledBackFromVersionId: null,
      deletedAt: null,
      daysUntilDeletion: null,
    },
    {
      id: 'publish-demo-2',
      propertyAlias: DEMO_ALIAS_PRINCIPAL,
      containerVersionId: '11',
      publishedAt: daysAgo(9),
      approvedBy: 'demo@ejemplo.com',
      isRollback: false,
      rolledBackFromVersionId: null,
      deletedAt: null,
      daysUntilDeletion: null,
    },
    // Fase 3 de la auditoría del sandbox: sin ninguna
    // fila con isRollback/deletedAt en el seed, los badges "Revertido"/"Se
    // eliminará en N días" del Historial solo se veían tras interactuar en
    // esa misma sesión — nunca en la carga inicial, a diferencia de una
    // propiedad real con historial real. Esta fila representa un rollback
    // real ya ocurrido antes de que arranque la demo (v10 tuvo un problema,
    // se volvió a v9) — `rolledBackFromVersionId` no necesita su propia fila
    // "v10 publicada" en este historial para ser coherente, es solo texto
    // trazable ("revertido desde v10").
    {
      id: 'publish-demo-rollback',
      propertyAlias: DEMO_ALIAS_PRINCIPAL,
      containerVersionId: '9',
      publishedAt: daysAgo(15),
      approvedBy: 'demo@ejemplo.com',
      isRollback: true,
      rolledBackFromVersionId: '10',
      deletedAt: null,
      daysUntilDeletion: null,
    },
    // Borrado pedido hace 5 días, dentro del plazo de 30 — `daysUntilDeletion`
    // se recalcula siempre al leer (GET .../publish-history, más abajo), este
    // valor queda solo para que el tipo no truene en el seed.
    {
      id: 'publish-demo-deletion-pending',
      propertyAlias: DEMO_ALIAS_PRINCIPAL,
      containerVersionId: '8',
      publishedAt: daysAgo(25),
      approvedBy: 'demo@ejemplo.com',
      isRollback: false,
      rolledBackFromVersionId: null,
      deletedAt: daysAgo(5),
      daysUntilDeletion: 25,
    },
  ];

  // Estado "publicado" (última versión live) vs. workspace actual — la fuente
  // real del Panel de aprobación (src/approval/diff.ts lista el contenedor GTM;
  // acá se modela explícito). El fixture cubre TODAS las situaciones que puede
  // renderizar Aprobación: agregados (con y sin item pendiente, con y sin
  // pausa), modificados (con pausa y sin pausa), eliminados, HTML agregado,
  // HTML modificado y HTML sin cambios, más `live` con contenido propio para
  // que publicar/rollback produzcan diffs reales.
  const customHtmlPixelRed =
    '<script>\n  window.demoPixel = true;\n  dataLayer.push({ "event": "pixel_view" });\n</script>\n';
  const customHtmlPixelBlue =
    '<script>\n  window.demoPixel = true;\n  dataLayer.push({ "event": "pixel_view", "version": 2 });\n</script>\n';
  const customHtmlTracking =
    '<script>\n  // tracking estable\n  window.track = window.track || function () {};\n</script>\n';
  const customHtmlLead =
    '<script>\n  var lead = { lead_id: "abc", score: 85 };\n  window.parent.postMessage(lead, "*");\n</script>\n';

  const gaaweRaw = (additional: Record<string, unknown> = {}): Record<string, unknown> => ({
    type: 'gaawe',
    ...additional,
  });
  const clickTriggerRaw = (additional: Record<string, unknown> = {}): Record<string, unknown> => ({
    type: 'CLICK',
    ...additional,
  });
  // Todo tag GA4 (gaawe) real siempre trae SU ID de medición — nunca queda
  // sin ninguna configuración de tracking (pedido explícito: la demo debe
  // mostrar la misma UI de modal en TODOS los tags, no dejar algunos con
  // "Sin parámetros configurados" mientras otros muestran ID de
  // medición + Parámetros). `purchaseParameters`/`addToCartParameters` se
  // reusan byte-a-byte entre `live`/`workspace` donde el tag no debe generar
  // diff (tag-purchase) — para eso son constantes, no literales inline.
  const purchaseParameters = [
    { key: 'value', value: '149.99' },
    { type: 'template', key: 'currency', value: '{{dlv - moneda}}' },
    { type: 'template', key: 'measurementIdOverride', value: '{{GA4 - Measurement ID}}' },
  ];
  const addToCartParameters = [
    { key: 'item_id', value: 'SKU-1042' },
    { type: 'template', key: 'measurementIdOverride', value: '{{GA4 - Measurement ID}}' },
  ];

  const liveContainers: Record<string, ContainerState> = {
    [DEMO_ALIAS_PRINCIPAL]: {
      tags: [
        // Sin cambios respecto del workspace (mismo firingTriggerId) — no debe
        // aparecer en el diff de Aprobación.
        gtmEntity(
          'tag',
          'tag-purchase',
          'GA4 - purchase',
          gaaweRaw({ parameter: purchaseParameters, firingTriggerId: ['trigger-purchase'] })
        ),
        // Disparaba con "Click botón 'Comprar'" — el workspace lo cambió por
        // trigger-add-to-cart (más el pausado): se quitó esa referencia, no
        // se borró el trigger en sí (PLAN "Otros cambios en este lote" — "Se
        // quitó del tag").
        gtmEntity(
          'tag',
          'tag-add-to-cart',
          'GA4 - add_to_cart',
          gaaweRaw({ parameter: addToCartParameters, firingTriggerId: ['trigger-demo-2'] })
        ),
        // Modificado SIN pausa en el workspace (cambió un parámetro). Referencia
        // trigger-view-item que está en el workspace (agregado) — mismo patrón
        // de html-tracking abajo: un tag live puede disparar con un trigger que
        // recién se está agregando.
        gtmEntity(
          'tag',
          'tag-view-item',
          'GA4 - view_item',
          gaaweRaw({ parameter: [{ key: 'measurementId', value: 'G-OLD' }], firingTriggerId: ['trigger-view-item'] })
        ),
        // HTML que cambia en el workspace (diff con +/-).
        gtmEntity('tag', 'tag-html-pixel', 'Custom HTML - pixel de prueba', htmlRaw(customHtmlPixelRed)),
        // HTML idéntico en ambos lados (mismo firingTriggerId) → NO debe aparecer en la tab "HTML personalizado".
        gtmEntity('tag', 'tag-html-tracking', 'Custom HTML - tracking estable', {
          ...htmlRaw(customHtmlTracking),
          firingTriggerId: ['trigger-all-pages'],
        }),
        // Receptora del contrato lead_calificado (ARCHITECTURE.md 12.2) — en live
        // y workspace IDÉNTICA (catalog-demo-4 la referencia, v12), sin pending
        // item propio: legada, se publica tal cual.
        gtmEntity(
          'tag',
          'entity-demo-ga4-lead',
          'GA4 - lead_calificado',
          gaaweRaw({
            parameter: [{ type: 'template', key: 'measurementIdOverride', value: '{{GA4 - Measurement ID}}' }],
            firingTriggerId: ['trigger-lead-calificado'],
          })
        ),
        // Solo existe acá: eliminarlo en el workspace lo muestra como "Eliminados"
        // (con su trigger, trigger-old-pixel).
        gtmEntity(
          'tag',
          'tag-old-pixel',
          'Pixel antiguo - conversion',
          gaaweRaw({
            parameter: [
              { key: 'value', value: '19.99' },
              { type: 'template', key: 'measurementIdOverride', value: '{{GA4 - Measurement ID}}' },
            ],
            firingTriggerId: ['trigger-old-pixel'],
          })
        ),
      ],
      triggers: [
        gtmEntity('trigger', 'trigger-purchase', 'Compra completada', {
          type: 'CUSTOM_EVENT',
          customEventFilter: [
            {
              type: 'EQUALS',
              parameter: [
                { key: 'arg0', value: '{{_event}}' },
                { key: 'arg1', value: 'purchase' },
              ],
            },
          ],
        }),
        // Sin cambios en sí (idéntico al de abajo) — lo único que cambia es
        // que tag-add-to-cart deja de referenciarlo en el workspace.
        gtmEntity('trigger', 'trigger-demo-2', 'Click botón "Comprar"', clickTriggerRaw()),
        // Solo existe acá (el workspace elimina tag-old-pixel entero, con su
        // trigger) — se muestra junto al tag en "Eliminados".
        gtmEntity('trigger', 'trigger-old-pixel', 'Click en botón de conversión viejo', {
          type: 'CLICK',
          filter: [
            {
              type: 'CONTAINS',
              parameter: [
                { key: 'arg0', value: '{{Click ID}}' },
                { key: 'arg1', value: 'old-pixel-btn' },
              ],
            },
          ],
        }),
        gtmEntity('trigger', 'trigger-lead-calificado', 'Lead calificado', {
          type: 'CUSTOM_EVENT',
          customEventFilter: [
            {
              type: 'EQUALS',
              parameter: [
                { key: 'arg0', value: '{{_event}}' },
                { key: 'arg1', value: 'lead_calificado' },
              ],
            },
          ],
        }),
      ],
      variables: [gtmEntity('variable', 'variable-currency', 'dlv - moneda', { type: 'v' })],
    },
    [DEMO_ALIAS_LANDING]: emptyContainerState(),
  };

  const pageviewTriggerRaw = (additional: Record<string, unknown> = {}): Record<string, unknown> => ({
    type: 'PAGEVIEW',
    ...additional,
  });
  const containsFilter = (variable: string, value: string) => [
    {
      type: 'CONTAINS',
      parameter: [
        { key: 'arg0', value: `{{${variable}}}` },
        { key: 'arg1', value },
      ],
    },
  ];

  const workspaceContainers: Record<string, ContainerState> = {
    [DEMO_ALIAS_PRINCIPAL]: {
      tags: [
        // Un tag real de GTM siempre dispara con al menos un trigger — todos acá lo tienen.
        gtmEntity(
          'tag',
          'tag-purchase',
          'GA4 - purchase',
          gaaweRaw({ parameter: purchaseParameters, firingTriggerId: ['trigger-purchase'] })
        ),
        // Modificado + pausado respecto de `live` — cuenta en "Modificados" y "Pausados".
        gtmEntity(
          'tag',
          'tag-add-to-cart',
          'GA4 - add_to_cart',
          gaaweRaw({ parameter: addToCartParameters, paused: true, firingTriggerId: ['trigger-add-to-cart'] })
        ),
        // Modificado SIN pausa: cambió un parámetro (measurementId).
        gtmEntity(
          'tag',
          'tag-view-item',
          'GA4 - view_item',
          gaaweRaw({ parameter: [{ key: 'measurementId', value: 'G-NEW' }], firingTriggerId: ['trigger-view-item'] })
        ),
        // HTML modificado (no agregado): está en `live` y workspace con distinto contenido.
        gtmEntity('tag', 'tag-html-pixel', 'Custom HTML - pixel de prueba', {
          ...htmlRaw(customHtmlPixelBlue),
          firingTriggerId: ['trigger-all-pages'],
        }),
        // HTML sin cambios — no debe salir en "HTML personalizado" ni como modificado.
        gtmEntity('tag', 'tag-html-tracking', 'Custom HTML - tracking estable', {
          ...htmlRaw(customHtmlTracking),
          firingTriggerId: ['trigger-all-pages'],
        }),
        // Agregado + pausado: su pending item (pending-demo-4, in_review por un
        // fallo de QA) engancha el detalle de pausa con la evidencia real.
        // Dispara `trigger-banner` (agregado) — el Panel de Aprobación muestra
        // el trigger DENTRO de la tarjeta del tag (lib/tag-context.ts, campo
        // firingTriggerId de GTM — contexto completo).
        gtmEntity(
          'tag',
          'tag-ga4-campaign',
          'GA4 - campaign_clicks',
          gaaweRaw({
            paused: true,
            // El ID de medición nunca es un "Event Parameter" — es la
            // configuración del tag, GTM lo separa en su propia UI (por eso
            // el modal de detalle también lo separa de "Parámetros").
            parameter: [{ type: 'template', key: 'measurementIdOverride', value: '{{GA4 - Measurement ID}}' }],
            firingTriggerId: ['trigger-banner'],
          })
        ),
        // Coincide con pending-demo-1: mismo entityId para que el badge de QA se enganche.
        // Parámetro de evento "monto_carrito" → {{dlv - monto_carrito}}
        // (variable-demo-3, agregada) + measurementIdOverride, compartiendo
        // la misma variable de ID de medición que tag-ga4-campaign.
        gtmEntity(
          'tag',
          'tag-demo-1',
          'GA4 - generate_lead',
          gaaweRaw({
            parameter: [
              { type: 'template', key: 'monto_carrito', value: '{{dlv - monto_carrito}}' },
              { type: 'template', key: 'measurementIdOverride', value: '{{GA4 - Measurement ID}}' },
            ],
            firingTriggerId: ['trigger-form-contacto'],
          })
        ),
        // Agregado, sin contraparte en `live` — su pending item (pending-demo-9)
        // está en `manual_required` (ver ARCHITECTURE.md 7.9), único ejemplo
        // real de ese estado en el seed. Mismo measurementIdOverride que el
        // resto de los tags GA4 del demo.
        gtmEntity(
          'tag',
          'tag-newsletter-signup',
          'GA4 - newsletter_signup',
          gaaweRaw({
            parameter: [{ type: 'template', key: 'measurementIdOverride', value: '{{GA4 - Measurement ID}}' }],
            firingTriggerId: ['trigger-newsletter-signup'],
          })
        ),
        // Receptora del contrato lead_calificado (ARCHITECTURE.md 12.2) — en
        // live y workspace idéntica (catalog-demo-4 la referencia). Mismo
        // measurementIdOverride que tag-ga4-campaign (variable-ga4-id).
        gtmEntity(
          'tag',
          'entity-demo-ga4-lead',
          'GA4 - lead_calificado',
          gaaweRaw({
            parameter: [{ type: 'template', key: 'measurementIdOverride', value: '{{GA4 - Measurement ID}}' }],
            firingTriggerId: ['trigger-lead-calificado'],
          })
        ),
        // Nota: tag-old-pixel NO está acá intencionalmente → se muestra como "Eliminados".
      ],
      triggers: [
        gtmEntity('trigger', 'trigger-purchase', 'Compra completada', {
          type: 'CUSTOM_EVENT',
          customEventFilter: [
            {
              type: 'EQUALS',
              parameter: [
                { key: 'arg0', value: '{{_event}}' },
                { key: 'arg1', value: 'purchase' },
              ],
            },
          ],
        }),
        gtmEntity(
          'trigger',
          'trigger-add-to-cart',
          'Click en "Agregar al carrito"',
          clickTriggerRaw({ filter: containsFilter('Click ID', 'add-to-cart-btn') })
        ),
        gtmEntity(
          'trigger',
          'trigger-view-item',
          'Vista de página de producto',
          pageviewTriggerRaw({ filter: containsFilter('Page URL', '/producto') })
        ),
        // Sin condición extra a propósito — dispara en cualquier página, como un pixel real de tracking.
        gtmEntity('trigger', 'trigger-all-pages', 'Todas las páginas', pageviewTriggerRaw()),
        gtmEntity('trigger', 'trigger-form-contacto', 'Envío de formulario de contacto', {
          type: 'FORM_SUBMIT',
          filter: containsFilter('Form ID', 'contacto'),
        }),
        // Dispara tag-newsletter-signup (agregado, ver pending-demo-9 —
        // manual_required).
        gtmEntity(
          'trigger',
          'trigger-newsletter-signup',
          'Click en "Suscribirme"',
          clickTriggerRaw({ filter: containsFilter('Click ID', 'suscribirme-btn') })
        ),
        // Se quitó de tag-add-to-cart (que ahora dispara con trigger-add-to-cart)
        // — sigue existiendo, sin cambios en sí mismo (también está en `live`,
        // idéntico). "Otros cambios en este lote" muestra "Se quitó del tag
        // GA4 - add_to_cart", nunca un huérfano sin explicación.
        gtmEntity('trigger', 'trigger-demo-2', 'Click botón "Comprar"', clickTriggerRaw()),
        // Dispara tag-ga4-campaign (firingTriggerId) — contexto completo, no tiene pending item propio.
        gtmEntity('trigger', 'trigger-banner', 'Click en banner promocional', clickTriggerRaw()),
        // Dispara entity-demo-ga4-lead — idéntico al de live (no genera diff).
        gtmEntity('trigger', 'trigger-lead-calificado', 'Lead calificado', {
          type: 'CUSTOM_EVENT',
          customEventFilter: [
            {
              type: 'EQUALS',
              parameter: [
                { key: 'arg0', value: '{{_event}}' },
                { key: 'arg1', value: 'lead_calificado' },
              ],
            },
          ],
        }),
      ],
      variables: [
        // `type: 'v'` es el código real de GTM para una Data Layer Variable
        // (no `'dlv'` — ese código no existe en la API real de GTM, era una
        // inconsistencia del seed: esta variable ya usaba 'v' correctamente,
        // pero las 2 sembradas después con el mismo prefijo "dlv - " en el
        // nombre copiaron el prefijo del NOMBRE como si fuera también el
        // código de `type`, hallazgo real de la verificación final de
        // fidelidad de datos — invisible hoy porque la UI nunca lee
        // `raw.type` de variables, pero rompería si algún día se agrega esa
        // lectura).
        gtmEntity('variable', 'variable-currency', 'dlv - moneda', { type: 'v' }),
        // Referenciada por tag-demo-1 vía {{dlv - monto_carrito}} — contexto completo, no tiene pending item propio.
        gtmEntity('variable', 'variable-demo-3', 'dlv - monto_carrito', { type: 'v' }),
        // Compartida por tag-demo-1 y tag-ga4-campaign (measurementIdOverride) — variable constante, aparece en AMBOS contextos.
        gtmEntity('variable', 'variable-ga4-id', 'GA4 - Measurement ID', { type: 'c', value: 'G-DEMO123' }),
      ],
    },
    [DEMO_ALIAS_LANDING]: {
      // Este Custom HTML es el emisor del contrato `lead_calificado` (eventContracts).
      tags: [
        gtmEntity('tag', 'entity-demo-custom-html-lead', 'Custom HTML - emitir lead_calificado', {
          ...htmlRaw(customHtmlLead),
          firingTriggerId: ['trigger-whatsapp'],
        }),
      ],
      triggers: [
        gtmEntity(
          'trigger',
          'trigger-whatsapp',
          'Click en botón de WhatsApp',
          clickTriggerRaw({ filter: containsFilter('Click ID', 'whatsapp-btn') })
        ),
      ],
      variables: [gtmEntity('variable', 'variable-fuente', 'dlv - fuente', { type: 'v' })],
    },
  };

  const catalogRows: CatalogRow[] = [
    {
      id: 'catalog-demo-1',
      propertyAlias: DEMO_ALIAS_PRINCIPAL,
      eventName: 'purchase',
      tagName: 'GA4 - purchase',
      tagType: 'gaawe',
      triggerName: 'Confirmación de compra',
      triggerType: 'CUSTOM_EVENT',
      triggerCondition: 'evento en dataLayer',
      triggerConditionDetail: 'event == "purchase"',
      parameters: [
        { name: 'value', source: 'dataLayer.value', type: 'number', description: 'Monto de la compra.' },
        { name: 'currency', source: 'dataLayer.currency', type: 'string', description: 'Moneda de la compra.' },
      ],
      status: 'active',
      containerVersionId: '12',
      publishedAt: daysAgo(3),
      approvedBy: 'demo@ejemplo.com',
      qaEvidenceUrl: '/api/pending-items/pending-demo-qa-1/qa-result',
    },
    {
      id: 'catalog-demo-2',
      propertyAlias: DEMO_ALIAS_PRINCIPAL,
      eventName: 'add_to_cart',
      tagName: 'GA4 - add_to_cart',
      tagType: 'gaawe',
      triggerName: 'Click botón "Comprar"',
      triggerType: 'CLICK',
      triggerCondition: 'click en elemento',
      triggerConditionDetail: 'add-to-cart-btn',
      parameters: [
        {
          name: 'item_id',
          source: 'dataLayer.item_id',
          type: 'string',
          description: 'ID del producto agregado al carrito.',
        },
      ],
      status: 'active',
      containerVersionId: '11',
      publishedAt: daysAgo(9),
      approvedBy: 'demo@ejemplo.com',
      // Regla "solo pasan los aprobados": una
      // fila activa del catálogo solo enlaza evidencia APROBADA — un QA
      // `in_review` (pending-demo-qa-2) nunca puede sustentar algo que está en
      // vivo. La evidencia aprobada real de add_to_cart es pending-demo-qa-5.
      qaEvidenceUrl: '/api/pending-items/pending-demo-qa-5/qa-result',
    },
    {
      id: 'catalog-demo-3',
      propertyAlias: DEMO_ALIAS_LANDING,
      eventName: 'generate_lead',
      tagName: 'GA4 - generate_lead',
      tagType: 'gaawe',
      triggerName: 'Envío de formulario',
      triggerType: 'FORM_SUBMIT',
      triggerCondition: 'formulario enviado',
      triggerConditionDetail: '#form-contacto',
      parameters: [
        { name: 'form_id', source: 'dataLayer.form_id', type: 'string', description: 'ID del formulario enviado.' },
      ],
      status: 'active',
      containerVersionId: '5',
      publishedAt: daysAgo(20),
      approvedBy: 'demo@ejemplo.com',
      // Evidencia aprobada real de generate_lead (pending-demo-qa-6); el QA
      // `in_review` pending-demo-qa-3 (parámetro vacío) queda solo en Pendientes.
      qaEvidenceUrl: '/api/pending-items/pending-demo-qa-6/qa-result',
    },
    // Ejemplo de contrato de evento cruzado (ARCHITECTURE.md 12.2): el Custom
    // HTML de landing-campanas emite este evento, y esta es la etiqueta GA4
    // de tienda-online que lo recibe — ver `eventContracts` más abajo.
    {
      id: 'catalog-demo-4',
      propertyAlias: DEMO_ALIAS_PRINCIPAL,
      eventName: 'lead_calificado',
      tagName: 'GA4 - lead_calificado',
      tagType: 'gaawe',
      triggerName: 'Lead calificado',
      triggerType: 'CUSTOM_EVENT',
      triggerCondition: 'evento en dataLayer',
      triggerConditionDetail: 'event == "lead_calificado"',
      parameters: [
        { name: 'lead_id', source: 'dataLayer.lead_id', type: 'string', description: 'ID del lead calificado.' },
        // Sin description a propósito: alimenta el filtro "Incluir incompletos"
        // del Catálogo (el PUT de descripción lo corrige en la demo, ver
        // demo-data.test.ts) — refleja que GTM no describe parámetros por defecto.
        { name: 'score', source: 'dataLayer.score', type: 'number' },
      ],
      status: 'active',
      containerVersionId: '12',
      publishedAt: daysAgo(3),
      approvedBy: 'demo@ejemplo.com',
      // Evidencia aprobada real de lead_calificado (pending-demo-qa-7); el QA
      // `in_review` pending-demo-qa-4 (trigger que nunca disparó) queda en Pendientes.
      qaEvidenceUrl: '/api/pending-items/pending-demo-qa-7/qa-result',
    },
    // Evento que un rollback sacó de la versión en vivo: el estado "Revertido"
    // es trazabilidad, nunca un borrado — ver src/catalog/reconcile.ts
    // (reconcileAfterRollback) y DATABASE.md.
    {
      id: 'catalog-demo-5',
      propertyAlias: DEMO_ALIAS_PRINCIPAL,
      eventName: 'begin_checkout',
      tagName: 'GA4 - begin_checkout',
      tagType: 'gaawe',
      triggerName: 'Inicio de checkout',
      triggerType: 'CUSTOM_EVENT',
      triggerCondition: 'evento en dataLayer',
      triggerConditionDetail: 'event == "begin_checkout"',
      parameters: [
        {
          name: 'checkout_step',
          source: 'dataLayer.checkout_step',
          type: 'number',
          description: 'Paso del checkout iniciado.',
        },
      ],
      status: 'rolled_back',
      containerVersionId: '10',
      publishedAt: daysAgo(15),
      approvedBy: 'demo@ejemplo.com',
      // Estuvo aprobado (pending-demo-qa-8, con su propio QA corrido) y un
      // rollback lo sacó de la versión en vivo — el badge "Revertido" es
      // trazabilidad; la evidencia aprobada sigue siendo válida. Antes esto
      // colgaba de pending-demo-qa-1 (purchase), un evento distinto.
      qaEvidenceUrl: '/api/pending-items/pending-demo-qa-8/qa-result',
    },
  ];

  const publishHistoryLanding: PublishHistoryEntry[] = [
    {
      id: 'publish-demo-3',
      propertyAlias: DEMO_ALIAS_LANDING,
      containerVersionId: '5',
      publishedAt: daysAgo(20),
      approvedBy: 'demo@ejemplo.com',
      isRollback: false,
      rolledBackFromVersionId: null,
      deletedAt: null,
      daysUntilDeletion: null,
    },
  ];

  // Un valor real "observado" por cada evento — es lo que alimenta la pista del
  // ícono de información en "Parámetros" (catalog-event-detail.tsx):
  // sin esto, la demo caía siempre al mensaje genérico por tipo, nunca a un
  // valor real como en la app de verdad.
  // Variedad de resultados REALES según src/qa/failure-classifier.ts (las únicas
  // categorías que este proyecto clasifica: selector_not_found, misconfigured_trigger_or_dynamic_render,
  // empty_parameter, o pasa) — nunca un motivo de fallo inventado fuera de esas 3.
  //
  // Regla "solo pasan los aprobados": los
  // eventos del Catálogo solo enlazan resultados APROBADOS (qa-1, qa-5..8); los
  // `in_review` (qa-2/3/4) quedan en el panel de Pendientes como lo que bloquean,
  // y la demo los re-corre en "Run QA" (ahora cubre in_review + rechazados,
  // espejo de src/qa/routes.ts).
  const qaResults: Record<string, QaResult> = {
    'pending-demo-qa-1': {
      itemId: 'pending-demo-qa-1',
      entityName: 'GA4 - purchase',
      qaStatus: 'approved',
      rejectedAt: null,
      rejectedNote: null,
      qaSpec: {
        baseUrl: 'https://tienda-online.demo/checkout/confirmacion',
        interactions: [
          { type: 'goto', url: '/checkout/confirmacion' },
          { type: 'wait', ms: 800 },
        ],
        expectedEvent: 'purchase',
      },
      lastQaResult: {
        passed: true,
        expectedEvent: 'purchase',
        observedDataLayer: [{ event: 'purchase', value: 149.99, currency: 'USD' }],
      },
    },
    // Evidencia APROBADA de los eventos activos del catálogo — una por evento
    // real, con el dataLayer observado, para que "Parámetros" muestre datos.
    'pending-demo-qa-5': {
      itemId: 'pending-demo-qa-5',
      entityName: 'GA4 - add_to_cart',
      qaStatus: 'approved',
      rejectedAt: null,
      rejectedNote: null,
      qaSpec: {
        baseUrl: 'https://tienda-online.demo/producto/123',
        interactions: [
          { type: 'goto', url: '/producto/123' },
          { type: 'click', selector: '#add-to-cart-btn' },
        ],
        expectedEvent: 'add_to_cart',
      },
      lastQaResult: {
        passed: true,
        expectedEvent: 'add_to_cart',
        observedDataLayer: [{ event: 'add_to_cart', item_id: 'SKU-101', currency: 'USD', value: 19.99 }],
      },
    },
    'pending-demo-qa-6': {
      itemId: 'pending-demo-qa-6',
      entityName: 'GA4 - generate_lead',
      qaStatus: 'approved',
      rejectedAt: null,
      rejectedNote: null,
      qaSpec: {
        baseUrl: 'https://tienda-online.demo/contacto',
        interactions: [
          { type: 'goto', url: '/contacto' },
          { type: 'fill', selector: '#email', value: 'test@ejemplo.com' },
          { type: 'click', selector: '#enviar' },
        ],
        expectedEvent: 'generate_lead',
      },
      lastQaResult: {
        passed: true,
        expectedEvent: 'generate_lead',
        observedDataLayer: [{ event: 'generate_lead', form_id: 'f-contacto', lead_id: 'L-2048' }],
      },
    },
    'pending-demo-qa-7': {
      itemId: 'pending-demo-qa-7',
      entityName: 'GA4 - lead_calificado',
      qaStatus: 'approved',
      rejectedAt: null,
      rejectedNote: null,
      qaSpec: {
        baseUrl: 'https://tienda-online.demo/',
        interactions: [
          { type: 'goto', url: '/' },
          { type: 'wait', ms: 1500 },
        ],
        expectedEvent: 'lead_calificado',
      },
      lastQaResult: {
        passed: true,
        expectedEvent: 'lead_calificado',
        observedDataLayer: [{ event: 'lead_calificado', lead_id: 'L-2048', score: 87 }],
      },
    },
    'pending-demo-qa-8': {
      itemId: 'pending-demo-qa-8',
      entityName: 'GA4 - begin_checkout',
      qaStatus: 'approved',
      rejectedAt: null,
      rejectedNote: null,
      qaSpec: {
        baseUrl: 'https://tienda-online.demo/checkout',
        interactions: [
          { type: 'goto', url: '/checkout' },
          { type: 'click', selector: '.continuar-checkout' },
        ],
        expectedEvent: 'begin_checkout',
      },
      lastQaResult: {
        passed: true,
        expectedEvent: 'begin_checkout',
        observedDataLayer: [{ event: 'begin_checkout', checkout_step: 1 }],
      },
    },
    // selector_not_found agotado: el botón/elemento nunca se encontró tras los 3 intentos, no se capturó nada.
    'pending-demo-qa-2': {
      itemId: 'pending-demo-qa-2',
      entityName: 'GA4 - add_to_cart',
      qaStatus: 'in_review',
      rejectedAt: null,
      rejectedNote: null,
      lastQaResult: {
        passed: false,
        expectedEvent: 'add_to_cart',
        reason: 'No se encontró el elemento en la página después de 3 intentos.',
        observedDataLayer: [],
      },
    },
    // empty_parameter: el evento sí se disparó, pero el dato vino vacío — no se inventa, va a revisión humana.
    'pending-demo-qa-3': {
      itemId: 'pending-demo-qa-3',
      entityName: 'GA4 - generate_lead',
      qaStatus: 'in_review',
      rejectedAt: null,
      rejectedNote: null,
      lastQaResult: {
        passed: false,
        expectedEvent: 'generate_lead',
        reason: 'Un parámetro llegó vacío y no se encontró ese dato en la página. Hace falta revisión humana.',
        observedDataLayer: [{ event: 'generate_lead', form_id: undefined }],
      },
    },
    // misconfigured_trigger_or_dynamic_render agotado: el evento esperado nunca llegó al dataLayer.
    'pending-demo-qa-4': {
      itemId: 'pending-demo-qa-4',
      entityName: 'GA4 - lead_calificado',
      qaStatus: 'in_review',
      rejectedAt: null,
      rejectedNote: null,
      lastQaResult: {
        passed: false,
        expectedEvent: 'lead_calificado',
        reason: 'El evento esperado no llegó después de 3 intentos. Hace falta revisión humana.',
        observedDataLayer: [],
      },
    },
  };

  // Hallazgo real de la verificación final de fidelidad de datos: estos dos
  // ids apuntaban al entityId del TAG (`entity-demo-custom-html-lead`/
  // `entity-demo-ga4-lead`), no a un `pendingItems.id` real — en producción
  // `event_contracts.emitter_item_id`/`receiver_item_id` son FK contra
  // `pending_items.id` (ver DATABASE.md/schema.ts), así que ese shape nunca
  // podría existir de verdad (y mi propia validación de la Fase 5 de
  // la auditoría del sandbox, más abajo en POST /event-contracts, lo rechazaría
  // si se intentara crear de nuevo). Invisible hoy porque nada en la UI
  // resuelve estos ids contra pendingItems para mostrar algo (solo se
  // muestran emitterProperty/receiverProperty, ver catalog-event-detail.tsx)
  // — pero es una referencia rota igual. `entity-demo-ga4-lead` es
  // deliberadamente "legada, sin pending item propio" (ver su comentario más
  // abajo), así que el receptor real más parecido en espíritu es
  // pending-demo-1 (mismo tema: calificar/generar un lead).
  const eventContracts: EventContract[] = [
    {
      id: 'contract-demo-1',
      eventName: 'lead_calificado',
      emitterProperty: DEMO_ALIAS_LANDING,
      emitterItemId: 'pending-demo-landing-1',
      receiverProperty: DEMO_ALIAS_PRINCIPAL,
      receiverItemId: 'pending-demo-1',
      parametersSchema: { lead_id: 'string', score: 'number' },
      mechanism: 'postMessage',
    },
  ];

  return {
    properties,
    workspaces: {
      [DEMO_ALIAS_PRINCIPAL]: [{ workspaceId: DEMO_WORKSPACE_ID, name: 'Principal' }],
      [DEMO_ALIAS_LANDING]: [{ workspaceId: 'ws-demo-2', name: 'Principal' }],
    },
    pendingItems: { [DEMO_ALIAS_PRINCIPAL]: pendingItems, [DEMO_ALIAS_LANDING]: pendingItemsLanding },
    publishHistory: { [DEMO_ALIAS_PRINCIPAL]: publishHistory, [DEMO_ALIAS_LANDING]: publishHistoryLanding },
    catalogRows,
    qaResults,
    // El contrato de landing-campanas → tienda-online aplica a las 2 (emisora y receptora) —
    // GET /properties/:alias/event-contracts real lo resuelve igual, por OR de ambas columnas.
    eventContracts: { [DEMO_ALIAS_PRINCIPAL]: eventContracts, [DEMO_ALIAS_LANDING]: eventContracts },
    rejections: { [DEMO_ALIAS_PRINCIPAL]: [], [DEMO_ALIAS_LANDING]: [] },
    modelConfig: {
      connected: true,
      provider: 'claude',
      selectedModel: 'claude-sonnet-5',
      maskedApiKey: 'sk-ant-••••demo',
      connectedAt: daysAgo(30),
      updatedAt: daysAgo(30),
    },
    // Fase 3 de la auditoría del sandbox: sin esto, Ajustes → Notificaciones
    // siempre arrancaba con el email vacío — a diferencia de producción,
    // donde `databaseHooks.user.create` (src/auth/auth.ts) precarga esta fila
    // con el email de la cuenta desde el alta. `userId` es un placeholder (el
    // sandbox nunca finge identidad real, ver cabecera del archivo) — la
    // pantalla no lo usa para nada más que devolverlo tal cual en el PUT.
    notificationPreferences: {
      userId: 'demo-user',
      email: 'demo@ejemplo.com',
      secondaryEmail: null,
      notifyApprovalReady: true,
      notifyPublished: true,
      notifyGa4Alerts: true,
    },
    // Fase 3: sin ningún accessGrant, el panel de Miembros mostraba "Sin
    // acceso" en las 2 propiedades. Desde la Fase 5, GET .../my-role también
    // deriva de esta misma fila ('demo-user') — así los dos quedan
    // consistentes entre sí en vez de tener el rol de "mi sesión" fijo por un
    // lado y la lista de accesos por otro.
    accessGrants: {
      [DEMO_ALIAS_PRINCIPAL]: [{ userId: 'demo-user', email: 'demo@ejemplo.com', role: 'admin' }],
      [DEMO_ALIAS_LANDING]: [{ userId: 'demo-user', email: 'demo@ejemplo.com', role: 'admin' }],
    },
    liveContainers,
    workspaceContainers,
    liveHistory: {},
    disconnectedProperties: [],
    // El "live" actual es la última versión publicada en el seed: 12 en
    // tienda-online (publish-demo-1) y 5 en landing (publish-demo-3).
    liveVersionIds: { [DEMO_ALIAS_PRINCIPAL]: '12', [DEMO_ALIAS_LANDING]: '5' },
    liveVersionHistory: {},
    // Un tag de ejemplo "creado a mano en GTM y movido a la carpeta del
    // agente" — Sincronizar lo encuentra la primera vez; adoptarlo lo saca
    // de esta lista (PLAN carpeta GTM Tracking Agent + Sincronizar).
    unmanagedAgentEntities: {
      [DEMO_ALIAS_PRINCIPAL]: [{ entityType: 'tag', entityId: 'tag-manual-demo', name: 'GA4 - manual_signup' }],
      [DEMO_ALIAS_LANDING]: [],
    },
    tagPlacementPolicy: null,
    // Muestra chica, NO el seed completo (ver el comentario del tipo,
    // arriba) — solo para que el modo demo pueda mostrar los 3 niveles de
    // protección (si no, nunca se ve ese comportamiento en sandbox, porque
    // el formulario nunca deja elegir protectionLevel, igual que en real).
    knowledgeParameters: [
      {
        id: 'demo-param-transaction_id',
        name: 'transaction_id',
        description: 'ID único de la transacción.',
        type: 'text',
      },
      { id: 'demo-param-currency', name: 'currency', description: 'Moneda de la transacción.', type: 'text' },
      {
        id: 'demo-param-value',
        name: 'value',
        description: 'Valor monetario total de la acción realizada.',
        type: 'currency',
      },
      { id: 'demo-param-item_id', name: 'item_id', description: 'ID del producto, plan o contenido.', type: 'text' },
      {
        id: 'demo-param-item_name',
        name: 'item_name',
        description: 'Nombre del producto, plan o contenido.',
        type: 'text',
      },
      { id: 'demo-param-price', name: 'price', description: 'Precio unitario del producto o plan.', type: 'currency' },
      {
        id: 'demo-param-quantity',
        name: 'quantity',
        description: 'Cantidad de unidades, si no se envía GA4 asume 1.',
        type: 'number',
      },
      { id: 'demo-param-method', name: 'method', description: 'Medio o mecanismo de la acción.', type: 'text' },
      {
        id: 'demo-param-section',
        name: 'section',
        description: 'Ruta o página donde ocurre la interacción.',
        type: 'text',
      },
      { id: 'demo-param-status', name: 'status', description: 'Estado final o resultado de la acción.', type: 'text' },
      {
        id: 'demo-param-option',
        name: 'option',
        description: 'Texto o nombre del elemento interactuado.',
        type: 'text',
      },
    ],
    knowledgeEvents: [
      {
        id: 'demo-event-purchase',
        name: 'purchase',
        description: 'Cuando completa una compra.',
        protectionLevel: 'ecommerce',
      },
      {
        id: 'demo-event-add_to_cart',
        name: 'add_to_cart',
        description: 'Cuando agrega un producto al carrito.',
        protectionLevel: 'ecommerce',
      },
      {
        id: 'demo-event-login',
        name: 'login',
        description: 'Cuando un usuario intenta o logra iniciar sesión.',
        protectionLevel: 'standard',
      },
      {
        id: 'demo-event-generate_lead',
        name: 'generate_lead',
        description: 'Cuando el usuario genera un lead.',
        protectionLevel: 'standard',
      },
      {
        id: 'demo-event-menu_click',
        name: 'menu_click',
        description: 'Click en cualquier elemento de un menú del sitio.',
        protectionLevel: 'custom',
      },
      {
        id: 'demo-event-form_send',
        name: 'form_send',
        description: 'Al enviar un formulario completado.',
        protectionLevel: 'custom',
      },
    ],
    // Opcionalidad sembrada por defecto (mismo criterio que
    // gtm/knowledge-seed.ts): item_id/item_name/quantity opcionales en TODO
    // evento ecommerce ("uno de los dos es obligatorio" / "si no se envía,
    // GA4 asume 1") — por eso NO quedan protectedForEcommerce más abajo,
    // aunque transaction_id/currency/value/price sí (obligatorios).
    knowledgeEventParameterLinks: [
      { eventId: 'demo-event-purchase', parameterId: 'demo-param-transaction_id', isOptional: false },
      { eventId: 'demo-event-purchase', parameterId: 'demo-param-currency', isOptional: false },
      { eventId: 'demo-event-purchase', parameterId: 'demo-param-value', isOptional: false },
      { eventId: 'demo-event-purchase', parameterId: 'demo-param-item_id', isOptional: true },
      { eventId: 'demo-event-purchase', parameterId: 'demo-param-item_name', isOptional: true },
      { eventId: 'demo-event-purchase', parameterId: 'demo-param-price', isOptional: false },
      { eventId: 'demo-event-purchase', parameterId: 'demo-param-quantity', isOptional: true },
      { eventId: 'demo-event-add_to_cart', parameterId: 'demo-param-currency', isOptional: false },
      { eventId: 'demo-event-add_to_cart', parameterId: 'demo-param-value', isOptional: false },
      { eventId: 'demo-event-add_to_cart', parameterId: 'demo-param-item_id', isOptional: true },
      { eventId: 'demo-event-add_to_cart', parameterId: 'demo-param-item_name', isOptional: true },
      { eventId: 'demo-event-add_to_cart', parameterId: 'demo-param-price', isOptional: false },
      { eventId: 'demo-event-add_to_cart', parameterId: 'demo-param-quantity', isOptional: true },
      { eventId: 'demo-event-login', parameterId: 'demo-param-method', isOptional: false },
      { eventId: 'demo-event-login', parameterId: 'demo-param-section', isOptional: false },
      { eventId: 'demo-event-login', parameterId: 'demo-param-status', isOptional: false },
      // generate_lead: value/currency condicionales ("si se puede calcular") — igual que knowledge-seed.ts.
      { eventId: 'demo-event-generate_lead', parameterId: 'demo-param-value', isOptional: true },
      { eventId: 'demo-event-generate_lead', parameterId: 'demo-param-currency', isOptional: true },
      { eventId: 'demo-event-menu_click', parameterId: 'demo-param-section', isOptional: false },
      { eventId: 'demo-event-menu_click', parameterId: 'demo-param-option', isOptional: true },
      { eventId: 'demo-event-form_send', parameterId: 'demo-param-section', isOptional: false },
      { eventId: 'demo-event-form_send', parameterId: 'demo-param-status', isOptional: false },
    ],
    organizationDeletionRequest: null,
    // Vínculo GA4 de las dos propiedades (GAP-1 del plan): tienda-online
    // healthy, landing con cross-check en warning (measurement_id ilegible
    // para la SA) — el collector de ambas coleccionó hace ~30 min, así que
    // `collectorStale` queda false y el estado demo se ve fresco.
    ga4Mappings: {
      [DEMO_ALIAS_PRINCIPAL]: { state: 'active', lastCollectedAt: new Date(now - 30 * 60 * 1000).toISOString() },
      [DEMO_ALIAS_LANDING]: { state: 'warning', lastCollectedAt: new Date(now - 30 * 60 * 1000).toISOString() },
    },
    sdkInstalledAliases: new Set(),
    containerRoles: {},
  };
}
