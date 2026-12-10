/**
 * Router de Sandbox (ver el comentario de cabecera de demo-data.ts) — acá
 * se cubre lo que no pasa por ningún componente en otros tests: el filtro
 * `missingDescription` y el PUT de descripción de parámetro (agregar/editar,
 * nunca borrar).
 */
import { describe, it, expect, beforeEach } from 'vitest';
import {
  DEMO_MONITORING_CHAT_NOTICE,
  DEMO_TAG_PLACEMENT_STORAGE_KEY,
  resetDemoData,
  resolveDemoRequest,
} from './demo-data';
import { computeEntityDiff } from './entity-diff';
import { isReadyForApprovalQueue } from './publish-outcome';
import { buildTagContexts, firingTriggerIds } from './tag-context';
import type { CatalogRow, EventContract, GtmProperty, PendingItem, QaResult, WorkspaceDiff } from './types';
import type { TagPlacementPolicy } from '../hooks/use-tag-placement-policy';
import type {
  Ga4EventSegmentation,
  Ga4OverviewEntry,
  Ga4PropertyHealth,
  Ga4PropertyMetrics,
  Ga4TrendPoint,
} from '../hooks/use-ga4-monitoring';

const DEMO_ALIAS_PRINCIPAL = 'tienda-online';

beforeEach(() => {
  resetDemoData();
});

async function catalogFor(query = ''): Promise<CatalogRow[]> {
  return resolveDemoRequest('GET', `/catalog?propertyAlias=${DEMO_ALIAS_PRINCIPAL}${query}`) as Promise<CatalogRow[]>;
}

describe('resolveDemoRequest — GET /pending-items/:id/qa-result', () => {
  it('no todos los eventos de ejemplo pasaron QA — hay varias situaciones reales, no solo "Pasó"', async () => {
    const passed = (await resolveDemoRequest('GET', '/pending-items/pending-demo-qa-1/qa-result')) as QaResult;
    const failed = (await resolveDemoRequest('GET', '/pending-items/pending-demo-qa-2/qa-result')) as QaResult;

    expect(passed.lastQaResult?.passed).toBe(true);
    expect(failed.qaStatus).toBe('in_review');
    expect(failed.lastQaResult?.passed).toBe(false);
    expect(failed.lastQaResult?.reason).toBe('No se encontró el elemento en la página después de 3 intentos.');
  });

  it('el seed de pendientes solo incluye tags (las piezas no tienen QA propio)', async () => {
    const items = (await resolveDemoRequest(
      'GET',
      `/properties/${DEMO_ALIAS_PRINCIPAL}/pending-items`
    )) as PendingItem[];

    expect(items.map((item) => item.qaStatus).sort()).toEqual(
      ['approved', 'approved', 'in_review', 'manual_required', 'pending'].sort()
    );
    expect(new Set(items.map((item) => item.entityType))).toEqual(new Set(['tag']));
  });

  it('un tag pausado por un fallo de QA se resuelve como in_review, con el motivo del fallo (nunca como "paused")', async () => {
    const result = (await resolveDemoRequest('GET', '/pending-items/pending-demo-4/qa-result')) as QaResult;

    expect(result.itemId).toBe('pending-demo-4');
    expect(result.entityName).toBe('GA4 - campaign_clicks');
    expect(result.qaStatus).toBe('in_review');
    expect(result.lastQaResult?.reason).toContain('El evento esperado no llegó después de 3 intentos');
    expect(result.lastQaResult?.error).toBe('misconfigured_trigger_or_dynamic_render');
  });

  it('los items del Catálogo (qaResults directos) no traen marca de rechazo', async () => {
    const result = (await resolveDemoRequest('GET', '/pending-items/pending-demo-qa-1/qa-result')) as QaResult;

    expect(result.rejectedAt).toBeNull();
    expect(result.rejectedNote).toBeNull();
  });

  it('un id inexistente en ambos lados sigue lanzando error', async () => {
    await expect(resolveDemoRequest('GET', '/pending-items/no-existe/qa-result')).rejects.toThrow(
      'No hay resultado de QA para "no-existe"'
    );
  });
});

describe('resolveDemoRequest — GET /properties/:alias/diff', () => {
  it('el diff cubre todas las situaciones: agregados, modificados (con/sin pausa), eliminados y html modificado', async () => {
    const diff = (await resolveDemoRequest('GET', `/properties/${DEMO_ALIAS_PRINCIPAL}/diff`)) as WorkspaceDiff;
    const { added, modified, removed } = computeEntityDiff(diff.live, diff.workspace);

    // Agregados: los 4 pending items con tag propio (badge de QA, incluye
    // pending-demo-9 en manual_required) + un tag pausado sin item pendiente
    // + los triggers nuevos del workspace (todo tag real dispara con al
    // menos un trigger, ver lib/demo-data.ts) + un trigger sin item
    // pendiente. trigger-demo-2 NO es "agregado" — existe sin cambios en
    // `live` y `workspace` (solo dejó de estar en firingTriggerId de
    // tag-add-to-cart, ver "modified" abajo).
    expect(added.map((entity) => entity.entityId).sort()).toEqual(
      [
        'tag-demo-1',
        'tag-ga4-campaign',
        'tag-newsletter-signup',
        'trigger-add-to-cart',
        'trigger-all-pages',
        'trigger-banner',
        'trigger-form-contacto',
        'trigger-newsletter-signup',
        'trigger-view-item',
        'variable-demo-3',
        'variable-ga4-id',
      ].sort()
    );

    // Modificados: con pausa (add_to_cart), sin pausa (view_item cambió de
    // parámetro) y un Custom HTML con contenido distinto.
    expect(modified.map((entity) => entity.entityId).sort()).toEqual(
      ['tag-add-to-cart', 'tag-html-pixel', 'tag-view-item'].sort()
    );

    // Eliminados: el pixel viejo y su trigger viejo solo existen en `live`.
    expect(removed.map((entity) => entity.entityId).sort()).toEqual(['tag-old-pixel', 'trigger-old-pixel'].sort());

    // Pausados: ambos tags con paused: true reciben su motivo (uno en agregados, uno en modificados).
    expect(diff.pauseReasons['tag-add-to-cart']).toContain('GA4 - add_to_cart');
    expect(diff.pauseReasons['tag-ga4-campaign']).toContain('GA4 - campaign_clicks');

    // HTML: solo el pixel modificado (el tracking idéntico en ambos lados NO debe aparecer)
    // y el diff muestra líneas removidas Y agregadas (modificado, no solo agregado).
    expect(diff.customHtmlDiffs.map((htmlDiff) => htmlDiff.tagId)).toEqual(['tag-html-pixel']);
    expect(diff.customHtmlDiffs[0].changes.some((change) => change.removed)).toBe(true);
    expect(diff.customHtmlDiffs[0].changes.some((change) => change.added)).toBe(true);

    // `live` conserva las entidades publicadas (fuente real del diff, no pendingItems).
    // +1 = entity-demo-ga4-lead (receptora del contrato lead_calificado, idéntica
    // en ambos lados y legada al publicar — no genera diff).
    expect(diff.live.tags).toHaveLength(7);
  });

  it('landing no tiene pendientes pero sí un workspace con html nuevo', async () => {
    const diff = (await resolveDemoRequest('GET', '/properties/landing-campanas/diff')) as WorkspaceDiff;

    expect(diff.workspace.tags.map((tag) => tag.entityId)).toContain('entity-demo-custom-html-lead');
    expect(diff.customHtmlDiffs).toHaveLength(1);
    expect(diff.live.tags).toHaveLength(0);
  });

  it('Aprobación (Cambio 3) con el fixture real: pending/in_review no entran, approved sí — el mismo predicado que usa el panel', async () => {
    const diff = (await resolveDemoRequest('GET', `/properties/${DEMO_ALIAS_PRINCIPAL}/diff`)) as WorkspaceDiff;
    const items = (await resolveDemoRequest(
      'GET',
      `/properties/${DEMO_ALIAS_PRINCIPAL}/pending-items`
    )) as PendingItem[];
    const pendingByEntityId = new Map(items.map((item) => [item.entityId, item]));
    const { added, modified } = computeEntityDiff(diff.live, diff.workspace);

    const addedForApproval = added.filter((entity) =>
      isReadyForApprovalQueue(entity, pendingByEntityId.get(entity.entityId))
    );
    const modifiedForApproval = modified.filter((entity) =>
      isReadyForApprovalQueue(entity, pendingByEntityId.get(entity.entityId))
    );

    // tag-ga4-campaign queda in_review (seed: pendiente-4 pausó el tag) →
    // filtrado de la cola a pesar de estar en el diff como agregado.
    expect(addedForApproval.map((entity) => entity.entityId)).not.toContain('tag-ga4-campaign');
    // tag-demo-1 (approved) sigue entrando directo.
    expect(addedForApproval.map((entity) => entity.entityId)).toContain('tag-demo-1');

    // tag-html-pixel queda pending → filtrado aunque el diff lo tenga como modificado.
    expect(modifiedForApproval.map((entity) => entity.entityId)).not.toContain('tag-html-pixel');
    // tag-view-item (approved) y tag-add-to-cart (pausado, nunca pidió QA) siguen.
    expect(modifiedForApproval.map((entity) => entity.entityId)).toContain('tag-view-item');
    expect(modifiedForApproval.map((entity) => entity.entityId)).toContain('tag-add-to-cart');

    // El diff crudo los mantiene (el filtro es de la cola de Aprobación, no del diff).
    expect(added.map((entity) => entity.entityId)).toContain('tag-ga4-campaign');
    expect(modified.map((entity) => entity.entityId)).toContain('tag-html-pixel');
    // Triggers/variables nunca tienen pending item propio → pasan directo.
    expect(addedForApproval.some((entity) => entity.entityType !== 'tag')).toBe(true);
  });

  it('después de publicar, el diff queda sin cambios (el workspace pasó a live)', async () => {
    await resolveDemoRequest(
      'POST',
      `/properties/${DEMO_ALIAS_PRINCIPAL}/publish`,
      JSON.stringify({ containerVersionId: '99' })
    );

    const diff = (await resolveDemoRequest('GET', `/properties/${DEMO_ALIAS_PRINCIPAL}/diff`)) as WorkspaceDiff;
    const { added, modified, removed } = computeEntityDiff(diff.live, diff.workspace);
    expect(added).toHaveLength(0);
    expect(modified).toHaveLength(0);
    expect(removed).toHaveLength(0);
  });

  it('tras publicar y luego revertir (rollback), el diff vuelve a mostrar los cambios', async () => {
    await resolveDemoRequest(
      'POST',
      `/properties/${DEMO_ALIAS_PRINCIPAL}/publish`,
      JSON.stringify({ containerVersionId: '99' })
    );
    const afterPublish = (await resolveDemoRequest('GET', `/properties/${DEMO_ALIAS_PRINCIPAL}/diff`)) as WorkspaceDiff;
    expect(computeEntityDiff(afterPublish.live, afterPublish.workspace).added).toHaveLength(0);

    await resolveDemoRequest(
      'POST',
      `/properties/${DEMO_ALIAS_PRINCIPAL}/rollback`,
      JSON.stringify({ targetVersionId: '12' })
    );
    const afterRollback = (await resolveDemoRequest(
      'GET',
      `/properties/${DEMO_ALIAS_PRINCIPAL}/diff`
    )) as WorkspaceDiff;
    // Se restauró el "live" previo a la publicación → el diff reaparece.
    expect(afterRollback.live.tags).toHaveLength(7);
    expect(computeEntityDiff(afterRollback.live, afterRollback.workspace).added.length).toBeGreaterThan(0);
  });

  it('tras un rollback, el catálogo reconcilia: lo de la versión restaurada a active y lo demás a rolled_back (simulación de src/catalog/reconcile.ts)', async () => {
    await resolveDemoRequest(
      'POST',
      `/properties/${DEMO_ALIAS_PRINCIPAL}/rollback`,
      JSON.stringify({ targetVersionId: '12' })
    );

    const catalog = (await resolveDemoRequest('GET', `/catalog?propertyAlias=${DEMO_ALIAS_PRINCIPAL}`)) as CatalogRow[];
    const byName = Object.fromEntries(catalog.map((row) => [row.eventName, row.status]));

    // v12 (restaurada) vuelve a estar en la versión en vivo.
    expect(byName['purchase']).toBe('active');
    expect(byName['lead_calificado']).toBe('active');
    // Los que estaban activos en otras versiones quedan marcados, no se borran.
    // add_to_cart se sembró con containerVersionId '11', pero su tag está en
    // vivo y sin pausa en la v12 restaurada → el reconcile es POR CONTENIDO
    // (src/catalog/reconcile.ts), no por versionId: queda active y adopta '12'.
    expect(byName['add_to_cart']).toBe('active');
    expect(byName['begin_checkout']).toBe('rolled_back'); // su tag no está en la v12 restaurada
  });

  it('tras volver a publicar, las filas rolled_back de esa versión vuelven a active', async () => {
    await resolveDemoRequest(
      'POST',
      `/properties/${DEMO_ALIAS_PRINCIPAL}/rollback`,
      JSON.stringify({ targetVersionId: '12' })
    );
    await resolveDemoRequest(
      'POST',
      `/properties/${DEMO_ALIAS_PRINCIPAL}/publish`,
      JSON.stringify({ containerVersionId: '11' })
    );

    const catalog = (await resolveDemoRequest('GET', `/catalog?propertyAlias=${DEMO_ALIAS_PRINCIPAL}`)) as CatalogRow[];
    const byName = Object.fromEntries(catalog.map((row) => [row.eventName, row.status]));

    expect(byName['add_to_cart']).toBe('rolled_back'); // pausado en el workspace publicado (reconcile por contenido)
    expect(byName['begin_checkout']).toBe('rolled_back'); // no existe en el workspace
  });

  it('permite N rollbacks seguidos mientras haya un publish previo por cada uno (Fase 6)', async () => {
    await resolveDemoRequest(
      'POST',
      `/properties/${DEMO_ALIAS_PRINCIPAL}/publish`,
      JSON.stringify({ containerVersionId: '13' })
    );
    await resolveDemoRequest(
      'POST',
      `/properties/${DEMO_ALIAS_PRINCIPAL}/publish`,
      JSON.stringify({ containerVersionId: '14' })
    );

    await resolveDemoRequest(
      'POST',
      `/properties/${DEMO_ALIAS_PRINCIPAL}/rollback`,
      JSON.stringify({ targetVersionId: '13' })
    );
    const afterFirst = (await resolveDemoRequest('GET', `/properties/${DEMO_ALIAS_PRINCIPAL}/diff`)) as WorkspaceDiff;
    expect(computeEntityDiff(afterFirst.live, afterFirst.workspace).added.length).toBe(0);

    // Segundo rollback consecutivo, sin publicar entre medio — antes quedaba
    // sin efecto en el contenido aunque el número de versión cambiara.
    await resolveDemoRequest(
      'POST',
      `/properties/${DEMO_ALIAS_PRINCIPAL}/rollback`,
      JSON.stringify({ targetVersionId: '12' })
    );
    const afterSecond = (await resolveDemoRequest('GET', `/properties/${DEMO_ALIAS_PRINCIPAL}/diff`)) as WorkspaceDiff;
    expect(computeEntityDiff(afterSecond.live, afterSecond.workspace).added.length).toBeGreaterThan(0);
  });

  it('rollback a una versión sin snapshot guardado (más allá de la última publicación de la sesión) falla claro en vez de desincronizar versión y contenido (Fase 6)', async () => {
    // Estado fresco: sin ningún publish interactivo todavía, la pila está
    // vacía. Rollback a la MISMA versión ya vigente (seed) sigue siendo un
    // no-op válido — nada que restaurar.
    await expect(
      resolveDemoRequest(
        'POST',
        `/properties/${DEMO_ALIAS_PRINCIPAL}/rollback`,
        JSON.stringify({ targetVersionId: '12' })
      )
    ).resolves.toEqual({ published: true });

    // Pero pedir una versión DISTINTA sin ningún snapshot pendiente no tiene
    // contenido real del que tirar — antes esto dejaba `liveVersionIds`
    // apuntando a '9' sin cambiar el contenido en vivo ni una pizca.
    await expect(
      resolveDemoRequest(
        'POST',
        `/properties/${DEMO_ALIAS_PRINCIPAL}/rollback`,
        JSON.stringify({ targetVersionId: '9' })
      )
    ).rejects.toThrow('No hay una copia guardada');
  });

  it('el número de versión siguiente sigue siendo el máximo histórico + 1 tras varios ciclos publish/rollback (Fase 6, nextContainerVersionId cubre el caso)', async () => {
    await resolveDemoRequest(
      'POST',
      `/properties/${DEMO_ALIAS_PRINCIPAL}/publish`,
      JSON.stringify({ containerVersionId: '13' })
    );
    await resolveDemoRequest(
      'POST',
      `/properties/${DEMO_ALIAS_PRINCIPAL}/publish`,
      JSON.stringify({ containerVersionId: '14' })
    );
    // Rollback a una versión MENOR que el máximo histórico (14) — el próximo
    // número de versión no debe retroceder solo porque el rollback más
    // reciente apunta "para atrás".
    await resolveDemoRequest(
      'POST',
      `/properties/${DEMO_ALIAS_PRINCIPAL}/rollback`,
      JSON.stringify({ targetVersionId: '13' })
    );

    const { containerVersionId } = (await resolveDemoRequest(
      'POST',
      `/properties/${DEMO_ALIAS_PRINCIPAL}/versions`,
      JSON.stringify({})
    )) as { containerVersionId: string };
    expect(containerVersionId).toBe('15');
  });

  it('GET /properties deriva de accessGrants en vez de devolver el estado sin filtrar (Fase 6, espejo de listAccessibleProperties)', async () => {
    const before = (await resolveDemoRequest('GET', '/properties')) as GtmProperty[];
    expect(before.map((p) => p.alias).sort()).toEqual([DEMO_ALIAS_PRINCIPAL, 'landing-campanas'].sort());

    await resolveDemoRequest('DELETE', `/properties/landing-campanas/access/demo-user`);
    const after = (await resolveDemoRequest('GET', '/properties')) as GtmProperty[];
    expect(after.map((p) => p.alias)).toEqual([DEMO_ALIAS_PRINCIPAL]);
  });
});

describe('resolveDemoRequest — GET /catalog missingDescription', () => {
  it('avisa de los fixtures sin description — la semilla tiene una a propósito para que el filtro muestre algo (regla "solo pasan los aprobados")', async () => {
    const rows = await catalogFor('&missingDescription=true');

    expect(rows.map((row) => row.eventName)).toEqual(['lead_calificado']);
    expect(rows[0].parameters.find((p) => p.name === 'score')?.description).toBeUndefined();
  });

  it('los eventos del catálogo SOLO enlazan evidencia de QA aprobada (nunca un in_review como pendiente-demo-qa-2/3/4)', async () => {
    const rows = await catalogFor();
    for (const row of rows) {
      const match = row.qaEvidenceUrl?.match(/\/pending-items\/([^/]+)\/qa-result$/);
      expect(
        match,
        `${row.eventName} debería tener qaEvidenceUrl con formato /pending-items/:id/qa-result`
      ).toBeTruthy();
      const result = (await resolveDemoRequest('GET', `/pending-items/${match![1]}/qa-result`)) as QaResult;
      expect(result.qaStatus).toBe('approved');
    }
  });
});

describe('resolveDemoRequest — POST /properties/:alias/folder-sync[/adopt] (PLAN carpeta GTM Tracking Agent + Sincronizar)', () => {
  it('descubre el tag de ejemplo creado a mano en GTM', async () => {
    const result = (await resolveDemoRequest('POST', `/properties/${DEMO_ALIAS_PRINCIPAL}/folder-sync`)) as {
      removedCount: number;
      discovered: Array<{ entityType: string; entityId: string; name: string }>;
    };

    expect(result.discovered).toEqual([
      { entityType: 'tag', entityId: 'tag-manual-demo', name: 'GA4 - manual_signup' },
    ]);
  });

  it('adoptarlo lo saca de lo descubierto en la próxima sincronización', async () => {
    await resolveDemoRequest(
      'POST',
      `/properties/${DEMO_ALIAS_PRINCIPAL}/folder-sync/adopt`,
      JSON.stringify({ entityType: 'tag', entityId: 'tag-manual-demo' })
    );

    const result = (await resolveDemoRequest('POST', `/properties/${DEMO_ALIAS_PRINCIPAL}/folder-sync`)) as {
      discovered: unknown[];
    };
    expect(result.discovered).toEqual([]);
  });

  it('una propiedad sin nada creado a mano no descubre nada', async () => {
    const result = (await resolveDemoRequest('POST', '/properties/landing-campanas/folder-sync')) as {
      discovered: unknown[];
    };
    expect(result.discovered).toEqual([]);
  });
});

describe('resolveDemoRequest — GET/PUT /organizations/active/tag-placement-policy', () => {
  it('sin configurar todavía, GET devuelve el default "independent" en vez de reventar (bug real: la ruta no estaba simulada)', async () => {
    const policy = await resolveDemoRequest('GET', '/organizations/active/tag-placement-policy');

    expect(policy).toEqual({ mode: 'independent', pairs: [] });
  });

  it('PUT guarda la política y el siguiente GET la refleja', async () => {
    await resolveDemoRequest(
      'PUT',
      '/organizations/active/tag-placement-policy',
      JSON.stringify({
        mode: 'split_by_type',
        pairs: [{ customHtmlProperty: DEMO_ALIAS_PRINCIPAL, listenerProperty: 'landing-campanas' }],
      })
    );

    const policy = await resolveDemoRequest('GET', '/organizations/active/tag-placement-policy');
    expect(policy).toEqual({
      mode: 'split_by_type',
      pairs: [{ customHtmlProperty: DEMO_ALIAS_PRINCIPAL, listenerProperty: 'landing-campanas' }],
    });
  });

  it('PUT guarda varios pares con el orden intacto', async () => {
    await resolveDemoRequest(
      'PUT',
      '/organizations/active/tag-placement-policy',
      JSON.stringify({
        mode: 'split_by_type',
        pairs: [
          { customHtmlProperty: DEMO_ALIAS_PRINCIPAL, listenerProperty: 'landing-campanas' },
          { customHtmlProperty: 'blog-corporativo', listenerProperty: 'checkout-v2' },
        ],
      })
    );

    const policy = (await resolveDemoRequest(
      'GET',
      '/organizations/active/tag-placement-policy'
    )) as TagPlacementPolicy;
    expect(policy.mode).toBe('split_by_type');
    expect(policy.pairs).toHaveLength(2);
  });

  it('PUT a split_by_type sin pares rechaza, sin guardar nada', async () => {
    await expect(
      resolveDemoRequest('PUT', '/organizations/active/tag-placement-policy', JSON.stringify({ mode: 'split_by_type' }))
    ).rejects.toThrow('split_by_type necesita al menos un par de propiedades');
  });

  it('PUT a split_by_type con el mismo alias para los 2 tipos de un par rechaza', async () => {
    await expect(
      resolveDemoRequest(
        'PUT',
        '/organizations/active/tag-placement-policy',
        JSON.stringify({
          mode: 'split_by_type',
          pairs: [{ customHtmlProperty: DEMO_ALIAS_PRINCIPAL, listenerProperty: DEMO_ALIAS_PRINCIPAL }],
        })
      )
    ).rejects.toThrow('tienen que ser propiedades distintas');
  });

  it('PUT a split_by_type con un alias repetido entre pares rechaza', async () => {
    await expect(
      resolveDemoRequest(
        'PUT',
        '/organizations/active/tag-placement-policy',
        JSON.stringify({
          mode: 'split_by_type',
          pairs: [
            { customHtmlProperty: DEMO_ALIAS_PRINCIPAL, listenerProperty: 'landing-campanas' },
            { customHtmlProperty: DEMO_ALIAS_PRINCIPAL, listenerProperty: 'checkout-v2' },
          ],
        })
      )
    ).rejects.toThrow('Una propiedad no puede repetirse entre pares de split_by_type.');
  });

  it('PUT a independent limpia los pares', async () => {
    await resolveDemoRequest(
      'PUT',
      '/organizations/active/tag-placement-policy',
      JSON.stringify({
        mode: 'split_by_type',
        pairs: [{ customHtmlProperty: DEMO_ALIAS_PRINCIPAL, listenerProperty: 'landing-campanas' }],
      })
    );

    await resolveDemoRequest(
      'PUT',
      '/organizations/active/tag-placement-policy',
      JSON.stringify({ mode: 'independent' })
    );

    const policy = await resolveDemoRequest('GET', '/organizations/active/tag-placement-policy');
    expect(policy).toEqual({ mode: 'independent', pairs: [] });
  });

  it('recarga de página: la memoria se resiembra pero la política guardada se restaura desde localStorage', async () => {
    const savedPolicy = {
      mode: 'split_by_type' as const,
      pairs: [{ customHtmlProperty: DEMO_ALIAS_PRINCIPAL, listenerProperty: 'landing-campanas' }],
    };
    // Sesión 1: el usuario guarda su configuración.
    await resolveDemoRequest('PUT', '/organizations/active/tag-placement-policy', JSON.stringify(savedPolicy));
    const persisted = window.localStorage.getItem(DEMO_TAG_PLACEMENT_STORAGE_KEY);
    expect(persisted).toBeTruthy();

    // La recarga resiembra el estado en memoria y NO llama a resetDemoData
    // (ese borrado solo ocurre al volver a activar el sandbox), así que el
    // localStorage queda como estaba. Simulamos ese corte de la memoria solo.
    resetDemoData();
    window.localStorage.setItem(DEMO_TAG_PLACEMENT_STORAGE_KEY, persisted as string);

    const policy = (await resolveDemoRequest(
      'GET',
      '/organizations/active/tag-placement-policy'
    )) as TagPlacementPolicy;
    expect(policy).toEqual(savedPolicy);
  });

  it('volver a activar el sandbox (resetDemoData) borra la política persistida, como el resto del estado', async () => {
    await resolveDemoRequest(
      'PUT',
      '/organizations/active/tag-placement-policy',
      JSON.stringify({
        mode: 'split_by_type',
        pairs: [{ customHtmlProperty: DEMO_ALIAS_PRINCIPAL, listenerProperty: 'landing-campanas' }],
      })
    );
    expect(window.localStorage.getItem(DEMO_TAG_PLACEMENT_STORAGE_KEY)).toBeTruthy();

    resetDemoData();

    expect(window.localStorage.getItem(DEMO_TAG_PLACEMENT_STORAGE_KEY)).toBeNull();
    const policy = await resolveDemoRequest('GET', '/organizations/active/tag-placement-policy');
    expect(policy).toEqual({ mode: 'independent', pairs: [] });
  });

  it('resetDemoData vuelve a sembrar el estado que leen todos los manejadores de lib/demo/', async () => {
    await resolveDemoRequest('POST', `/properties/${DEMO_ALIAS_PRINCIPAL}/disconnect`);
    const afterDisconnect = (await resolveDemoRequest('GET', '/properties')) as GtmProperty[];
    expect(afterDisconnect.some((property) => property.alias === DEMO_ALIAS_PRINCIPAL)).toBe(false);

    resetDemoData();

    const afterReset = (await resolveDemoRequest('GET', '/properties')) as GtmProperty[];
    expect(afterReset.some((property) => property.alias === DEMO_ALIAS_PRINCIPAL)).toBe(true);
    expect(await resolveDemoRequest('GET', '/properties/disconnected')).toEqual([]);
  });
});

describe('resolveDemoRequest — GET/POST/PUT/DELETE /organizations/active/knowledge/... (espejo de gtm/knowledge.ts)', () => {
  it('el estado inicial ya trae una muestra (nunca vacío — toda organización real se siembra al crearse, ver gtm/knowledge-seed.ts)', async () => {
    const knowledge = (await resolveDemoRequest('GET', '/organizations/active/knowledge')) as {
      events: Array<{ name: string; protectionLevel: string }>;
      parameters: unknown[];
    };
    expect(knowledge.events.length).toBeGreaterThan(0);
    expect(knowledge.parameters.length).toBeGreaterThan(0);
    expect(knowledge.events.some((e) => e.protectionLevel === 'ecommerce')).toBe(true);
    expect(knowledge.events.some((e) => e.protectionLevel === 'standard')).toBe(true);
    expect(knowledge.events.some((e) => e.protectionLevel === 'custom')).toBe(true);
  });

  it('crea un evento y lo lista con `parameters: []` y `protectionLevel: "custom"` (nunca otro nivel — eso solo lo siembra el backend)', async () => {
    const created = (await resolveDemoRequest(
      'POST',
      '/organizations/active/knowledge/events',
      JSON.stringify({ name: 'evento-nuevo-de-test', description: 'compra confirmada' })
    )) as { id: string; name: string };

    const knowledge = (await resolveDemoRequest('GET', '/organizations/active/knowledge')) as {
      events: Array<{ id: string; name: string; parameters: unknown[] }>;
    };
    expect(knowledge.events).toContainEqual({
      id: created.id,
      name: 'evento-nuevo-de-test',
      description: 'compra confirmada',
      protectionLevel: 'custom',
      parameters: [],
    });
  });

  it('rechaza un nombre de evento duplicado (case-insensitive) — incluso contra uno de la muestra sembrada', async () => {
    await expect(
      resolveDemoRequest(
        'POST',
        '/organizations/active/knowledge/events',
        JSON.stringify({ name: 'Purchase', description: 'otra' })
      )
    ).rejects.toThrow('Ya existe un evento llamado "Purchase".');
  });

  it('rechaza crear un evento nuevo al llegar al tope de 55 (contando la muestra ya sembrada)', async () => {
    const { events: seeded } = (await resolveDemoRequest('GET', '/organizations/active/knowledge')) as {
      events: unknown[];
    };
    for (let i = seeded.length; i < 55; i++) {
      await resolveDemoRequest(
        'POST',
        '/organizations/active/knowledge/events',
        JSON.stringify({ name: `evento_${i}`, description: 'relleno' })
      );
    }

    await expect(
      resolveDemoRequest(
        'POST',
        '/organizations/active/knowledge/events',
        JSON.stringify({ name: 'uno_de_mas', description: 'no debería entrar' })
      )
    ).rejects.toThrow('Ya se llegó al máximo de 55 eventos');
  });

  describe('protección por nivel (ecommerce/standard/custom, ver knowledge-panel.tsx)', () => {
    it('un evento "ecommerce" de la muestra rechaza update/delete/asociar parámetro', async () => {
      const { events } = (await resolveDemoRequest('GET', '/organizations/active/knowledge')) as {
        events: Array<{ id: string; protectionLevel: string }>;
      };
      const ecommerceEvent = events.find((e) => e.protectionLevel === 'ecommerce')!;

      await expect(
        resolveDemoRequest(
          'PUT',
          `/organizations/active/knowledge/events/${ecommerceEvent.id}`,
          JSON.stringify({ name: 'x', description: 'y' })
        )
      ).rejects.toThrow('no se puede editar');
      await expect(
        resolveDemoRequest('DELETE', `/organizations/active/knowledge/events/${ecommerceEvent.id}`)
      ).rejects.toThrow('no se puede borrar');
    });

    it('un evento "standard" de la muestra permite update pero rechaza delete', async () => {
      const { events } = (await resolveDemoRequest('GET', '/organizations/active/knowledge')) as {
        events: Array<{ id: string; protectionLevel: string; name: string }>;
      };
      const standardEvent = events.find((e) => e.protectionLevel === 'standard')!;

      const updated = await resolveDemoRequest(
        'PUT',
        `/organizations/active/knowledge/events/${standardEvent.id}`,
        JSON.stringify({ name: standardEvent.name, description: 'descripción nueva' })
      );
      expect(updated).toMatchObject({ description: 'descripción nueva' });

      await expect(
        resolveDemoRequest('DELETE', `/organizations/active/knowledge/events/${standardEvent.id}`)
      ).rejects.toThrow('no se puede borrar');
    });

    // Criterio real (espejo de isProtectedForEcommerce en gtm/knowledge.ts):
    // protegido = obligatorio (isOptional: false) en al menos un evento
    // 'ecommerce' — nunca una lista de nombres fija. En la muestra chica del
    // sandbox, `currency`/`value`/`price`/`transaction_id` son obligatorios
    // en purchase/add_to_cart (protegidos); `item_id`/`item_name`/`quantity`
    // quedan opcionales en ambos (NO protegidos, se pueden editar/borrar).
    it('un parámetro OBLIGATORIO en un evento "ecommerce" (protectedForEcommerce) rechaza rename/delete/editar descripción/editar tipo — solo lectura completo', async () => {
      const { events, parameters } = (await resolveDemoRequest('GET', '/organizations/active/knowledge')) as {
        events: Array<{
          id: string;
          protectionLevel: string;
          parameters: Array<{ id: string; name: string; isOptional: boolean }>;
        }>;
        parameters: Array<{
          id: string;
          name: string;
          description: string;
          type: string | null;
          protectedForEcommerce: boolean;
        }>;
      };
      const ecommerceEvent = events.find((e) => e.protectionLevel === 'ecommerce')!;
      const requiredLink = ecommerceEvent.parameters.find((p) => !p.isOptional)!;
      const lockedParam = parameters.find((p) => p.id === requiredLink.id)!;
      expect(lockedParam.protectedForEcommerce).toBe(true);

      await expect(
        resolveDemoRequest(
          'PUT',
          `/organizations/active/knowledge/parameters/${lockedParam.id}`,
          JSON.stringify({ name: 'nombre-distinto', description: lockedParam.description, type: lockedParam.type })
        )
      ).rejects.toThrow('no se puede editar');
      // Ni siquiera tocando solo la descripción o el tipo, sin renombrar — protegido es solo lectura COMPLETO.
      await expect(
        resolveDemoRequest(
          'PUT',
          `/organizations/active/knowledge/parameters/${lockedParam.id}`,
          JSON.stringify({ name: lockedParam.name, description: 'descripción nueva', type: lockedParam.type })
        )
      ).rejects.toThrow('no se puede editar');
      await expect(
        resolveDemoRequest('DELETE', `/organizations/active/knowledge/parameters/${lockedParam.id}`)
      ).rejects.toThrow('no se puede borrar');
    });

    it('un parámetro OPCIONAL en todos los eventos ecommerce que lo usan (item_id) NO queda protegido — se puede editar y borrar', async () => {
      const { events, parameters } = (await resolveDemoRequest('GET', '/organizations/active/knowledge')) as {
        events: Array<{ name: string; parameters: Array<{ id: string; name: string; isOptional: boolean }> }>;
        parameters: Array<{ id: string; name: string; protectedForEcommerce: boolean }>;
      };
      const purchase = events.find((e) => e.name === 'purchase')!;
      const itemIdLink = purchase.parameters.find((p) => p.name === 'item_id')!;
      expect(itemIdLink.isOptional).toBe(true);
      const itemId = parameters.find((p) => p.id === itemIdLink.id)!;
      expect(itemId.protectedForEcommerce).toBe(false);

      const updated = await resolveDemoRequest(
        'PUT',
        `/organizations/active/knowledge/parameters/${itemId.id}`,
        JSON.stringify({ name: itemId.name, description: 'descripción nueva', type: null })
      );
      expect(updated).toMatchObject({ description: 'descripción nueva' });
    });
  });

  describe('opcionalidad por evento (isOptional) — base de protectedForEcommerce, y lo que el chat necesita saber', () => {
    it('al asociar un parámetro se puede marcar isOptional: true, y GET lo devuelve embebido', async () => {
      const event = (await resolveDemoRequest(
        'POST',
        '/organizations/active/knowledge/events',
        JSON.stringify({ name: 'evento-opcional-test', description: 'evento de prueba' })
      )) as { id: string };
      const parameter = (await resolveDemoRequest(
        'POST',
        '/organizations/active/knowledge/parameters',
        JSON.stringify({ name: 'parametro-opcional-test', description: 'parámetro de prueba' })
      )) as { id: string };

      await resolveDemoRequest(
        'POST',
        `/organizations/active/knowledge/events/${event.id}/parameters`,
        JSON.stringify({ parameterId: parameter.id, isOptional: true })
      );

      const knowledge = (await resolveDemoRequest('GET', '/organizations/active/knowledge')) as {
        events: Array<{ id: string; parameters: Array<{ id: string; isOptional: boolean }> }>;
      };
      expect(knowledge.events.find((e) => e.id === event.id)?.parameters).toEqual([
        {
          id: parameter.id,
          name: 'parametro-opcional-test',
          description: 'parámetro de prueba',
          type: null,
          protectedForEcommerce: false,
          isOptional: true,
        },
      ]);
    });

    it('sin pasar isOptional al asociar, queda false (obligatorio) por default', async () => {
      const event = (await resolveDemoRequest(
        'POST',
        '/organizations/active/knowledge/events',
        JSON.stringify({ name: 'evento-default-test', description: 'evento de prueba' })
      )) as { id: string };
      const parameter = (await resolveDemoRequest(
        'POST',
        '/organizations/active/knowledge/parameters',
        JSON.stringify({ name: 'parametro-default-test', description: 'parámetro de prueba' })
      )) as { id: string };

      await resolveDemoRequest(
        'POST',
        `/organizations/active/knowledge/events/${event.id}/parameters`,
        JSON.stringify({ parameterId: parameter.id })
      );

      const knowledge = (await resolveDemoRequest('GET', '/organizations/active/knowledge')) as {
        events: Array<{ id: string; parameters: Array<{ id: string; isOptional: boolean }> }>;
      };
      expect(knowledge.events.find((e) => e.id === event.id)?.parameters[0]?.isOptional).toBe(false);
    });

    it('PUT .../events/:eventId/parameters/:parameterId cambia isOptional de una asociación ya existente, sin desasociar', async () => {
      const event = (await resolveDemoRequest(
        'POST',
        '/organizations/active/knowledge/events',
        JSON.stringify({ name: 'evento-cambio-opcional', description: 'evento de prueba' })
      )) as { id: string };
      const parameter = (await resolveDemoRequest(
        'POST',
        '/organizations/active/knowledge/parameters',
        JSON.stringify({ name: 'parametro-cambio-opcional', description: 'parámetro de prueba' })
      )) as { id: string };
      await resolveDemoRequest(
        'POST',
        `/organizations/active/knowledge/events/${event.id}/parameters`,
        JSON.stringify({ parameterId: parameter.id })
      );

      await resolveDemoRequest(
        'PUT',
        `/organizations/active/knowledge/events/${event.id}/parameters/${parameter.id}`,
        JSON.stringify({ isOptional: true })
      );

      const knowledge = (await resolveDemoRequest('GET', '/organizations/active/knowledge')) as {
        events: Array<{ id: string; parameters: Array<{ id: string; isOptional: boolean }> }>;
      };
      const links = knowledge.events.find((e) => e.id === event.id)?.parameters;
      expect(links).toHaveLength(1);
      expect(links?.[0]?.isOptional).toBe(true);
    });

    it('rechaza cambiar isOptional en un evento "ecommerce" (tampoco se puede editar la relación)', async () => {
      const { events } = (await resolveDemoRequest('GET', '/organizations/active/knowledge')) as {
        events: Array<{ id: string; protectionLevel: string; parameters: Array<{ id: string }> }>;
      };
      const ecommerceEvent = events.find((e) => e.protectionLevel === 'ecommerce' && e.parameters.length > 0)!;

      await expect(
        resolveDemoRequest(
          'PUT',
          `/organizations/active/knowledge/events/${ecommerceEvent.id}/parameters/${ecommerceEvent.parameters[0]!.id}`,
          JSON.stringify({ isOptional: true })
        )
      ).rejects.toThrow('no se puede editar');
    });

    // Nota (hallazgo de auditoría): `protectedForEcommerce` se RECALCULA en
    // cada GET a partir de `isOptional`, así que en teoría un parámetro
    // podría dejar de estar protegido si la asociación que lo hacía
    // obligatorio pasara a opcional. En la práctica esto nunca ocurre acá ni
    // en el backend real: la única fuente de asociaciones a un evento
    // 'ecommerce' es el seed, y `assertEventEditable` bloquea CUALQUIER
    // cambio (incluido `isOptional`) sobre un evento 'ecommerce' — el test de
    // arriba ya cubre ese rechazo. Por diseño, `protectedForEcommerce` queda
    // fijo para siempre una vez sembrada la organización.
  });

  it('edita un evento existente', async () => {
    const created = (await resolveDemoRequest(
      'POST',
      '/organizations/active/knowledge/events',
      JSON.stringify({ name: 'view_item', description: 'vio un producto' })
    )) as { id: string };

    const updated = await resolveDemoRequest(
      'PUT',
      `/organizations/active/knowledge/events/${created.id}`,
      JSON.stringify({ name: 'view_item', description: 'vio la ficha de un producto' })
    );

    expect(updated).toMatchObject({ description: 'vio la ficha de un producto' });
  });

  it('borra un evento', async () => {
    const created = (await resolveDemoRequest(
      'POST',
      '/organizations/active/knowledge/events',
      JSON.stringify({ name: 'temporal', description: 'para borrar' })
    )) as { id: string };

    await resolveDemoRequest('DELETE', `/organizations/active/knowledge/events/${created.id}`);

    const knowledge = (await resolveDemoRequest('GET', '/organizations/active/knowledge')) as {
      events: Array<{ id: string }>;
    };
    expect(knowledge.events.some((e) => e.id === created.id)).toBe(false);
  });

  it('crea un parámetro con `type` y lo lista', async () => {
    const { parameters: seeded } = (await resolveDemoRequest('GET', '/organizations/active/knowledge')) as {
      parameters: unknown[];
    };
    const created = await resolveDemoRequest(
      'POST',
      '/organizations/active/knowledge/parameters',
      JSON.stringify({ name: 'monto_local', description: 'monto en la moneda local', type: 'currency' })
    );
    expect(created).toMatchObject({ name: 'monto_local', type: 'currency' });

    const knowledge = (await resolveDemoRequest('GET', '/organizations/active/knowledge')) as {
      parameters: unknown[];
    };
    expect(knowledge.parameters).toHaveLength(seeded.length + 1);
  });

  it('sin `type`, el parámetro queda con `type: null`', async () => {
    const created = await resolveDemoRequest(
      'POST',
      '/organizations/active/knowledge/parameters',
      JSON.stringify({ name: 'sin_tipo', description: 'sin tipo definido' })
    );
    expect(created).toMatchObject({ type: null });
  });

  it('rechaza un `type` que no es ninguno de los 5 valores permitidos', async () => {
    await expect(
      resolveDemoRequest(
        'POST',
        '/organizations/active/knowledge/parameters',
        JSON.stringify({ name: 'monto_invalido', description: 'monto', type: 'boolean' })
      )
    ).rejects.toThrow('"type" inválido');
  });

  it('rechaza crear un parámetro nuevo al llegar al tope de 32 (contando la muestra ya sembrada)', async () => {
    const { parameters: seeded } = (await resolveDemoRequest('GET', '/organizations/active/knowledge')) as {
      parameters: unknown[];
    };
    for (let i = seeded.length; i < 32; i++) {
      await resolveDemoRequest(
        'POST',
        '/organizations/active/knowledge/parameters',
        JSON.stringify({ name: `param_${i}`, description: 'relleno' })
      );
    }

    await expect(
      resolveDemoRequest(
        'POST',
        '/organizations/active/knowledge/parameters',
        JSON.stringify({ name: 'uno_de_mas', description: 'no debería entrar' })
      )
    ).rejects.toThrow('Ya se llegó al máximo de 32 parámetros');
  });

  it('asocia un parámetro a un evento — GET lo devuelve embebido', async () => {
    const event = (await resolveDemoRequest(
      'POST',
      '/organizations/active/knowledge/events',
      JSON.stringify({ name: 'refund', description: 'reembolso' })
    )) as { id: string };
    const parameter = (await resolveDemoRequest(
      'POST',
      '/organizations/active/knowledge/parameters',
      JSON.stringify({ name: 'refund_amount', description: 'monto devuelto' })
    )) as { id: string };

    await resolveDemoRequest(
      'POST',
      `/organizations/active/knowledge/events/${event.id}/parameters`,
      JSON.stringify({ parameterId: parameter.id })
    );

    const knowledge = (await resolveDemoRequest('GET', '/organizations/active/knowledge')) as {
      events: Array<{ id: string; parameters: Array<{ id: string }> }>;
    };
    expect(knowledge.events.find((e) => e.id === event.id)?.parameters).toEqual([
      {
        id: parameter.id,
        name: 'refund_amount',
        description: 'monto devuelto',
        type: null,
        protectedForEcommerce: false,
        isOptional: false,
      },
    ]);
  });

  it('el mismo parámetro se puede asociar a MÁS DE UN evento', async () => {
    const eventA = (await resolveDemoRequest(
      'POST',
      '/organizations/active/knowledge/events',
      JSON.stringify({ name: 'add_to_wishlist', description: 'agregó a favoritos' })
    )) as { id: string };
    const eventB = (await resolveDemoRequest(
      'POST',
      '/organizations/active/knowledge/events',
      JSON.stringify({ name: 'remove_from_wishlist', description: 'sacó de favoritos' })
    )) as { id: string };
    const parameter = (await resolveDemoRequest(
      'POST',
      '/organizations/active/knowledge/parameters',
      JSON.stringify({ name: 'wishlist_item_id', description: 'id del item' })
    )) as { id: string };

    await resolveDemoRequest(
      'POST',
      `/organizations/active/knowledge/events/${eventA.id}/parameters`,
      JSON.stringify({ parameterId: parameter.id })
    );
    await resolveDemoRequest(
      'POST',
      `/organizations/active/knowledge/events/${eventB.id}/parameters`,
      JSON.stringify({ parameterId: parameter.id })
    );

    const knowledge = (await resolveDemoRequest('GET', '/organizations/active/knowledge')) as {
      events: Array<{ id: string; parameters: Array<{ id: string }> }>;
    };
    expect(knowledge.events.find((e) => e.id === eventA.id)?.parameters).toHaveLength(1);
    expect(knowledge.events.find((e) => e.id === eventB.id)?.parameters).toHaveLength(1);
  });

  it('desasocia un parámetro de un evento', async () => {
    const event = (await resolveDemoRequest(
      'POST',
      '/organizations/active/knowledge/events',
      JSON.stringify({ name: 'compra-de-test-1', description: 'compra' })
    )) as { id: string };
    const parameter = (await resolveDemoRequest(
      'POST',
      '/organizations/active/knowledge/parameters',
      JSON.stringify({ name: 'monto-de-test-1', description: 'monto' })
    )) as { id: string };
    await resolveDemoRequest(
      'POST',
      `/organizations/active/knowledge/events/${event.id}/parameters`,
      JSON.stringify({ parameterId: parameter.id })
    );

    await resolveDemoRequest('DELETE', `/organizations/active/knowledge/events/${event.id}/parameters/${parameter.id}`);

    const knowledge = (await resolveDemoRequest('GET', '/organizations/active/knowledge')) as {
      events: Array<{ id: string; parameters: unknown[] }>;
    };
    expect(knowledge.events.find((e) => e.id === event.id)?.parameters).toEqual([]);
  });

  it('borrar un parámetro global lo desasocia de todos los eventos que lo usaban (cascada)', async () => {
    const event = (await resolveDemoRequest(
      'POST',
      '/organizations/active/knowledge/events',
      JSON.stringify({ name: 'compra-de-test-2', description: 'compra' })
    )) as { id: string };
    const parameter = (await resolveDemoRequest(
      'POST',
      '/organizations/active/knowledge/parameters',
      JSON.stringify({ name: 'monto-de-test-2', description: 'monto' })
    )) as { id: string };
    await resolveDemoRequest(
      'POST',
      `/organizations/active/knowledge/events/${event.id}/parameters`,
      JSON.stringify({ parameterId: parameter.id })
    );

    await resolveDemoRequest('DELETE', `/organizations/active/knowledge/parameters/${parameter.id}`);

    const knowledge = (await resolveDemoRequest('GET', '/organizations/active/knowledge')) as {
      events: Array<{ id: string; parameters: unknown[] }>;
      parameters: Array<{ id: string }>;
    };
    expect(knowledge.events.find((e) => e.id === event.id)?.parameters).toEqual([]);
    expect(knowledge.parameters.some((p) => p.id === parameter.id)).toBe(false);
  });
});

describe('resolveDemoRequest — PUT /properties/:alias/catalog/:id/parameters/:name', () => {
  it('completa la description de un parámetro que no la tenía (score) y el filtro deja de mostrarlo', async () => {
    const [row] = await catalogFor('&missingDescription=true');

    await resolveDemoRequest(
      'PUT',
      `/properties/${DEMO_ALIAS_PRINCIPAL}/catalog/${row.id}/parameters/score`,
      JSON.stringify({ description: 'Puntaje del lead calificado.' })
    );

    const after = await catalogFor();
    const updated = after.find((r) => r.id === row.id)!;
    expect(updated.parameters.find((p) => p.name === 'score')?.description).toBe('Puntaje del lead calificado.');
    expect(await catalogFor('&missingDescription=true')).toEqual([]);
  });

  it('corrige la description de un parámetro que ya la tenía', async () => {
    const before = await catalogFor();
    const row = before.find((r) => r.parameters.some((p) => p.name === 'currency'))!;

    await resolveDemoRequest(
      'PUT',
      `/properties/${DEMO_ALIAS_PRINCIPAL}/catalog/${row.id}/parameters/currency`,
      JSON.stringify({ description: 'Corregida a mano.' })
    );

    const after = await catalogFor();
    const updated = after.find((r) => r.id === row.id)!;
    expect(updated.parameters.find((p) => p.name === 'currency')?.description).toBe('Corregida a mano.');
  });

  it('rechaza una description vacía — nunca se borra', async () => {
    const [row] = await catalogFor();

    await expect(
      resolveDemoRequest(
        'PUT',
        `/properties/${DEMO_ALIAS_PRINCIPAL}/catalog/${row.id}/parameters/${row.parameters[0].name}`,
        JSON.stringify({ description: '' })
      )
    ).rejects.toThrow();
  });

  it('rechaza una fila de catálogo inexistente', async () => {
    await expect(
      resolveDemoRequest(
        'PUT',
        `/properties/${DEMO_ALIAS_PRINCIPAL}/catalog/no-existe/parameters/currency`,
        JSON.stringify({ description: 'x' })
      )
    ).rejects.toThrow();
  });

  it('rechaza un nombre de parámetro que no existe en esa fila', async () => {
    const [row] = await catalogFor();

    await expect(
      resolveDemoRequest(
        'PUT',
        `/properties/${DEMO_ALIAS_PRINCIPAL}/catalog/${row.id}/parameters/no_existe`,
        JSON.stringify({ description: 'x' })
      )
    ).rejects.toThrow();
  });
});

describe('demo — contexto por tag (lib/tag-context.ts)', () => {
  it('arma el contexto de tag-ga4-campaign (trigger-banner) y de tag-demo-1 (parámetro template → variable-demo-3)', async () => {
    const diff = (await resolveDemoRequest('GET', `/properties/${DEMO_ALIAS_PRINCIPAL}/diff`)) as WorkspaceDiff;
    const { added } = computeEntityDiff(diff.live, diff.workspace);
    const { contexts, unattached } = buildTagContexts(added.map((entity) => ({ entity })));

    const byId = new Map(contexts.map((context) => [context.tag.entity.entityId, context]));
    expect(byId.get('tag-ga4-campaign')?.triggers.map((row) => row.entity.entityId)).toEqual(['trigger-banner']);
    expect(byId.get('tag-demo-1')?.triggers.map((row) => row.entity.entityId)).toEqual(['trigger-form-contacto']);
    expect(byId.get('tag-demo-1')?.parameters).toEqual([
      { key: 'monto_carrito', value: '{{dlv - monto_carrito}}', kind: 'template', variableId: 'dlv - monto_carrito' },
      {
        key: 'measurementIdOverride',
        value: '{{GA4 - Measurement ID}}',
        kind: 'template',
        variableId: 'GA4 - Measurement ID',
      },
    ]);
    expect(byId.get('tag-demo-1')?.variables.map((row) => row.entity.entityId)).toEqual([
      'variable-demo-3',
      'variable-ga4-id',
    ]);
    expect(byId.get('tag-newsletter-signup')?.triggers.map((row) => row.entity.entityId)).toEqual([
      'trigger-newsletter-signup',
    ]);
    expect(contexts).toHaveLength(3);
    // trigger-add-to-cart/trigger-view-item/trigger-all-pages disparan tags
    // "modificados" (no están en `added`, así que acá no tienen cabecera que
    // los reclame).
    expect(unattached.map((row) => row.entity.entityId).sort()).toEqual(
      ['trigger-add-to-cart', 'trigger-all-pages', 'trigger-view-item'].sort()
    );
  });

  it('trigger-demo-2 ya no es huérfano — se quitó del firingTriggerId de tag-add-to-cart, avisa "Se quitó del tag"', async () => {
    const diff = (await resolveDemoRequest('GET', `/properties/${DEMO_ALIAS_PRINCIPAL}/diff`)) as WorkspaceDiff;
    const { added, modified } = computeEntityDiff(diff.live, diff.workspace);

    // No es "agregado" ni "modificado" — la entidad en sí no cambió, solo dejó
    // de estar referenciada por tag-add-to-cart.
    expect(added.map((e) => e.entityId)).not.toContain('trigger-demo-2');
    expect(modified.map((e) => e.entityId)).not.toContain('trigger-demo-2');

    const liveTag = diff.live.tags.find((t) => t.entityId === 'tag-add-to-cart')!;
    const workspaceTag = diff.workspace.tags.find((t) => t.entityId === 'tag-add-to-cart')!;
    expect(firingTriggerIds(liveTag.raw)).toContain('trigger-demo-2');
    expect(firingTriggerIds(workspaceTag.raw)).not.toContain('trigger-demo-2');
  });
});

describe('demo — selección por checkbox en Aprobación (espejo de POST /versions y /reject)', () => {
  it('/versions con itemIds pausa los tags aprobados NO seleccionados y deja activo el marcado', async () => {
    await resolveDemoRequest(
      'POST',
      `/properties/${DEMO_ALIAS_PRINCIPAL}/versions`,
      JSON.stringify({ workspaceId: 'ws-demo-1', itemIds: ['pending-demo-1'] })
    );

    const diff = (await resolveDemoRequest('GET', `/properties/${DEMO_ALIAS_PRINCIPAL}/diff`)) as WorkspaceDiff;
    const paused = diff.workspace.tags
      .filter((tag) => (tag.raw as { paused?: boolean })?.paused === true)
      .map((tag) => tag.entityId);

    // tag-demo-1 = pending-demo-1 = aprobado + seleccionado → queda activo.
    expect(paused).not.toContain('tag-demo-1');
    // tag-view-item = pending-demo-7 = aprobado pero NO seleccionado → se pausa.
    expect(paused).toContain('tag-view-item');
    // Los no aprobados (campaign in_review, html-pixel pending) se pausan igual.
    expect(paused).toContain('tag-ga4-campaign');
    expect(paused).toContain('tag-html-pixel');
    // Sin pending item (legado/adoptado): nunca se pausa en silencio.
    expect(paused).not.toContain('tag-purchase');
  });

  it('/versions sin itemIds publica el workspace completo (no pausa a los aprobados)', async () => {
    await resolveDemoRequest(
      'POST',
      `/properties/${DEMO_ALIAS_PRINCIPAL}/versions`,
      JSON.stringify({ workspaceId: 'ws-demo-1' })
    );

    const diff = (await resolveDemoRequest('GET', `/properties/${DEMO_ALIAS_PRINCIPAL}/diff`)) as WorkspaceDiff;
    const paused = diff.workspace.tags
      .filter((tag) => (tag.raw as { paused?: boolean })?.paused === true)
      .map((tag) => tag.entityId);

    expect(paused).not.toContain('tag-demo-1');
    expect(paused).not.toContain('tag-view-item');
    expect(paused).toContain('tag-ga4-campaign');
  });

  it('/reject con itemIds marca rechazados SOLO los seleccionados', async () => {
    await resolveDemoRequest(
      'POST',
      `/properties/${DEMO_ALIAS_PRINCIPAL}/reject`,
      JSON.stringify({ workspaceId: 'ws-demo-1', itemIds: ['pending-demo-1'], note: 'falta moneda' })
    );

    const items = (await resolveDemoRequest(
      'GET',
      `/properties/${DEMO_ALIAS_PRINCIPAL}/pending-items`
    )) as PendingItem[];
    const byId = new Map(items.map((item) => [item.id, item]));
    expect(byId.get('pending-demo-1')?.rejectedAt).toBeTruthy();
    expect(byId.get('pending-demo-1')?.rejectedNote).toBe('falta moneda');
    // El resto del workspace NO quedó rechazado.
    expect(byId.get('pending-demo-7')?.rejectedAt).toBeUndefined();
    expect(byId.get('pending-demo-4')?.rejectedAt).toBeUndefined();
  });

  it('/reject sin itemIds marca rechazado el workspace completo (comportamiento de siempre)', async () => {
    await resolveDemoRequest(
      'POST',
      `/properties/${DEMO_ALIAS_PRINCIPAL}/reject`,
      JSON.stringify({ workspaceId: 'ws-demo-1' })
    );

    const items = (await resolveDemoRequest(
      'GET',
      `/properties/${DEMO_ALIAS_PRINCIPAL}/pending-items`
    )) as PendingItem[];
    expect(items.every((item) => item.rejectedAt !== null)).toBe(true);
  });
});

describe('resolveDemoRequest — handlers de auditoría (fase 2)', () => {
  it('GET /pending-items filtra por workspaceId (espejo de src/approval/routes.ts)', async () => {
    const withWorkspace = (await resolveDemoRequest(
      'GET',
      `/properties/${DEMO_ALIAS_PRINCIPAL}/pending-items?workspaceId=ws-demo-1`
    )) as PendingItem[];
    expect(withWorkspace).toHaveLength(5);

    const otherWorkspace = (await resolveDemoRequest(
      'GET',
      `/properties/${DEMO_ALIAS_PRINCIPAL}/pending-items?workspaceId=ws-otra`
    )) as PendingItem[];
    expect(otherWorkspace).toHaveLength(0);
  });

  it('aprobados por run-qa quedan con reviewedAt (la Fecha de revisión del Panel de Aprobación)', async () => {
    // pending-demo-4 (campaign_clicks) está in_review y en qaResults → elegible.
    await resolveDemoRequest(
      'POST',
      `/properties/${DEMO_ALIAS_PRINCIPAL}/pending-items/run-qa`,
      JSON.stringify({ workspaceId: 'ws-demo-1', itemIds: ['pending-demo-4'] })
    );

    // La Fecha de revisión la lee el panel desde el pending item (entity-status-table.tsx),
    // no desde GET /pending-items/:id/qa-result (que el backend real no incluye).
    const items = (await resolveDemoRequest(
      'GET',
      `/properties/${DEMO_ALIAS_PRINCIPAL}/pending-items`
    )) as PendingItem[];
    const item = items.find((candidate) => candidate.id === 'pending-demo-4')!;
    expect(item.qaStatus).toBe('approved');
    expect(item.reviewedAt).toBeTruthy();
  });

  it('POST .../pending-items/:id/manual-preview-opened deja constancia de quién/cuándo, nunca un resultado automatizado', async () => {
    await resolveDemoRequest(
      'POST',
      `/properties/${DEMO_ALIAS_PRINCIPAL}/pending-items/pending-demo-4/manual-preview-opened`
    );

    const items = (await resolveDemoRequest(
      'GET',
      `/properties/${DEMO_ALIAS_PRINCIPAL}/pending-items`
    )) as PendingItem[];
    const item = items.find((candidate) => candidate.id === 'pending-demo-4')!;
    expect(item.manualPreviewResult).toBeNull();
    expect(item.manualPreviewBy).toBe('demo@ejemplo.com');
    expect(item.manualPreviewAt).toBeTruthy();
  });

  it('pending-demo-9 (manual_required) es alcanzable navegando el seed, con eventConfig, y recorre el ciclo completo QA manual → aprobar manualmente', async () => {
    // Sin esto, el botón "Abrir QA manual"/"Aprobar manualmente"
    // (ARCHITECTURE.md 7.7/7.8/7.9) era inalcanzable navegando la demo —
    // nadie que la probara iba a ver ese feature nunca (hallazgo real de
    // auditoría).
    const items = (await resolveDemoRequest(
      'GET',
      `/properties/${DEMO_ALIAS_PRINCIPAL}/pending-items`
    )) as PendingItem[];
    const item = items.find((candidate) => candidate.id === 'pending-demo-9')!;
    expect(item).toBeDefined();
    expect(item.qaStatus).toBe('manual_required');
    expect((item.qaSpec as { eventConfig?: unknown })?.eventConfig).toBeDefined();

    await resolveDemoRequest(
      'POST',
      `/properties/${DEMO_ALIAS_PRINCIPAL}/pending-items/pending-demo-9/manual-preview-opened`
    );
    await resolveDemoRequest(
      'POST',
      `/properties/${DEMO_ALIAS_PRINCIPAL}/pending-items/pending-demo-9/approve-manually`,
      JSON.stringify({ note: 'El evento llega bien, el bloqueo era del sitio.' })
    );

    const after = (await resolveDemoRequest(
      'GET',
      `/properties/${DEMO_ALIAS_PRINCIPAL}/pending-items`
    )) as PendingItem[];
    const approved = after.find((candidate) => candidate.id === 'pending-demo-9')!;
    expect(approved.qaStatus).toBe('approved');
    expect(approved.manualPreviewBy).toBe('demo@ejemplo.com');
    expect(approved.manualApprovalNote).toBe('El evento llega bien, el bloqueo era del sitio.');
  });

  it('POST /pending-items/:id/approve-manually rechaza sin nota', async () => {
    await expect(
      resolveDemoRequest(
        'POST',
        `/properties/${DEMO_ALIAS_PRINCIPAL}/pending-items/pending-demo-4/approve-manually`,
        JSON.stringify({ note: '' })
      )
    ).rejects.toThrow(/nota es obligatoria/);
  });

  it('POST /pending-items/:id/approve-manually rechaza un item que no está en manual_required', async () => {
    // pending-demo-4 está 'in_review' en el seed, no 'manual_required'.
    await expect(
      resolveDemoRequest(
        'POST',
        `/properties/${DEMO_ALIAS_PRINCIPAL}/pending-items/pending-demo-4/approve-manually`,
        JSON.stringify({ note: 'motivo' })
      )
    ).rejects.toThrow(/ya no está en revisión manual/);
  });

  it('POST /pending-items/:id/approve-manually rechaza con rol insuficiente (chequeo server-side, no solo el gate del botón)', async () => {
    await resolveDemoRequest(
      'POST',
      `/properties/${DEMO_ALIAS_PRINCIPAL}/access`,
      JSON.stringify({ userId: 'demo-user', role: 'editor' })
    );

    await expect(
      resolveDemoRequest(
        'POST',
        `/properties/${DEMO_ALIAS_PRINCIPAL}/pending-items/pending-demo-9/approve-manually`,
        JSON.stringify({ note: 'motivo' })
      )
    ).rejects.toThrow(/permiso suficiente/);
  });

  it('POST /versions devuelve una versión determinística (máximo histórico + 1), nunca un id aleatorio', async () => {
    const first = (await resolveDemoRequest('POST', `/properties/${DEMO_ALIAS_PRINCIPAL}/versions`)) as {
      containerVersionId: string;
    };
    const second = (await resolveDemoRequest('POST', `/properties/${DEMO_ALIAS_PRINCIPAL}/versions`)) as {
      containerVersionId: string;
    };
    // El seed no publica (publishHistory y catálogo siguen en v12) → repetir el
    // pre-chequeo no mueve el contador.
    expect(first.containerVersionId).toBe('13');
    expect(second.containerVersionId).toBe('13');

    // Tras publicar '13', el siguiente pre-chequeo calcula 14.
    await resolveDemoRequest(
      'POST',
      `/properties/${DEMO_ALIAS_PRINCIPAL}/publish`,
      JSON.stringify({ containerVersionId: '13' })
    );
    const after = (await resolveDemoRequest('POST', `/properties/${DEMO_ALIAS_PRINCIPAL}/versions`)) as {
      containerVersionId: string;
    };
    expect(after.containerVersionId).toBe('14');
  });

  it('publicar conserva los pending items (espejo de src/approval/routes.ts), no los borra', async () => {
    await resolveDemoRequest(
      'POST',
      `/properties/${DEMO_ALIAS_PRINCIPAL}/publish`,
      JSON.stringify({ containerVersionId: '99' })
    );

    const items = (await resolveDemoRequest(
      'GET',
      `/properties/${DEMO_ALIAS_PRINCIPAL}/pending-items`
    )) as PendingItem[];
    expect(items).toHaveLength(5);
  });

  it('el contrato ya sembrado (contract-demo-1) referencia pending items reales de cada propiedad, no entityIds (hallazgo real de fidelidad de datos)', async () => {
    const fromLanding = (await resolveDemoRequest(
      'GET',
      `/properties/landing-campanas/event-contracts`
    )) as EventContract[];
    const contract = fromLanding.find((c) => c.id === 'contract-demo-1')!;
    expect(contract).toBeDefined();

    const landingItems = (await resolveDemoRequest(
      'GET',
      `/properties/landing-campanas/pending-items`
    )) as PendingItem[];
    expect(landingItems.some((item) => item.id === contract.emitterItemId)).toBe(true);

    const principalItems = (await resolveDemoRequest(
      'GET',
      `/properties/${DEMO_ALIAS_PRINCIPAL}/pending-items`
    )) as PendingItem[];
    expect(principalItems.some((item) => item.id === contract.receiverItemId)).toBe(true);
  });

  it('POST /event-contracts registra un contrato visible desde la emisora y la receptora (OR de ambas columnas)', async () => {
    const { id } = (await resolveDemoRequest(
      'POST',
      '/event-contracts',
      JSON.stringify({
        eventName: 'reserva_completada',
        emitterProperty: DEMO_ALIAS_PRINCIPAL,
        emitterItemId: 'pending-demo-html',
        receiverProperty: 'landing-campanas',
        receiverItemId: 'pending-demo-landing-1',
        parametersSchema: { booking_id: 'string' },
        mechanism: 'dataLayer',
      })
    )) as { id: string };

    const fromEmitter = (await resolveDemoRequest(
      'GET',
      `/properties/${DEMO_ALIAS_PRINCIPAL}/event-contracts`
    )) as EventContract[];
    const fromReceiver = (await resolveDemoRequest(
      'GET',
      `/properties/landing-campanas/event-contracts`
    )) as EventContract[];
    expect(fromEmitter.find((contract) => contract.id === id)?.eventName).toBe('reserva_completada');
    expect(fromReceiver.find((contract) => contract.id === id)?.receiverItemId).toBe('pending-demo-landing-1');
  });

  it('POST /event-contracts valida el itemId contra la propiedad declarada (espejo de assertItemBelongsToProperty)', async () => {
    const base = {
      eventName: 'clima_cambiado',
      emitterProperty: DEMO_ALIAS_PRINCIPAL,
      receiverProperty: 'landing-campanas',
      mechanism: 'postMessage' as const,
    };
    await expect(
      resolveDemoRequest(
        'POST',
        '/event-contracts',
        JSON.stringify({ ...base, emitterItemId: 'pending-demo-landing-1', receiverItemId: 'pending-demo-landing-1' })
      )
    ).rejects.toThrow('El item emisor no pertenece a la propiedad');
    await expect(
      resolveDemoRequest(
        'POST',
        '/event-contracts',
        JSON.stringify({ ...base, emitterItemId: 'pending-demo-html', receiverItemId: 'pending-demo-html' })
      )
    ).rejects.toThrow('El item receptor no pertenece a la propiedad');
  });

  it('POST /event-contracts valida como el backend: sin alias conectado, mismo alias en ambo lados o duplicado', async () => {
    const base = {
      eventName: 'clima_cambiado',
      emitterItemId: 'pending-demo-landing-1',
      receiverItemId: 'pending-demo-html',
      mechanism: 'postMessage' as const,
    };
    await expect(
      resolveDemoRequest(
        'POST',
        '/event-contracts',
        JSON.stringify({ ...base, emitterProperty: 'no-existe', receiverProperty: DEMO_ALIAS_PRINCIPAL })
      )
    ).rejects.toThrow('emisor o el receptor');
    await expect(
      resolveDemoRequest(
        'POST',
        '/event-contracts',
        JSON.stringify({ ...base, emitterProperty: DEMO_ALIAS_PRINCIPAL, receiverProperty: DEMO_ALIAS_PRINCIPAL })
      )
    ).rejects.toThrow('propiedades distintas');
    // `lead_calificado` ya está contratado igual que el seed (landing→tienda) → duplicado rechazado.
    await expect(
      resolveDemoRequest(
        'POST',
        '/event-contracts',
        JSON.stringify({
          ...base,
          emitterProperty: 'landing-campanas',
          receiverProperty: DEMO_ALIAS_PRINCIPAL,
          eventName: 'lead_calificado',
        })
      )
    ).rejects.toThrow('Ya existe un contrato');
  });

  it('GET /properties/disconnected devuelve la propiedad desconectada con los campos que espera la UI', async () => {
    await resolveDemoRequest('POST', `/properties/${DEMO_ALIAS_PRINCIPAL}/disconnect`);

    const disconnected = (await resolveDemoRequest('GET', '/properties/disconnected')) as Array<{
      alias: string;
      accountId: string;
      containerId: string;
      daysUntilDeletion: number;
    }>;
    expect(disconnected.map((entry) => entry.alias)).toContain(DEMO_ALIAS_PRINCIPAL);
    // PERO sigue siendo capaz de "reconectar": la propiedad activa no se borra del estado.
    const propertiesAfter = (await resolveDemoRequest('GET', '/properties')) as Array<{ alias: string }>;
    expect(propertiesAfter.map((p) => p.alias)).not.toContain(DEMO_ALIAS_PRINCIPAL);
  });

  it('desconectar y reconectar preserva la propiedad tal cual (el resto del estado no se toca)', async () => {
    const { property } = (await resolveDemoRequest('POST', `/properties/${DEMO_ALIAS_PRINCIPAL}/disconnect`)) as {
      property: { alias: string; containerId: string };
    };
    expect(property.containerId).toBeTruthy();

    await resolveDemoRequest('POST', `/properties/${DEMO_ALIAS_PRINCIPAL}/reconnect`);

    const properties = (await resolveDemoRequest('GET', '/properties')) as Array<{ alias: string }>;
    expect(properties.map((p) => p.alias)).toContain(DEMO_ALIAS_PRINCIPAL);
    expect((await resolveDemoRequest('GET', '/properties/disconnected')) as unknown[]).toEqual([]);
  });

  it('renombrar repuntea el alias en todas las colecciones (espejo de src/gtm/property-rename.ts)', async () => {
    await resolveDemoRequest(
      'POST',
      `/properties/${DEMO_ALIAS_PRINCIPAL}/rename`,
      JSON.stringify({ newAlias: 'tienda-online-v2' })
    );

    const properties = (await resolveDemoRequest('GET', '/properties')) as Array<{ alias: string }>;
    expect(properties.map((p) => p.alias)).toContain('tienda-online-v2');
    expect(properties.map((p) => p.alias)).not.toContain(DEMO_ALIAS_PRINCIPAL);

    // El catálogo y los contrastes siguen apuntando al nuevo alias.
    const catalog = (await resolveDemoRequest('GET', '/catalog?propertyAlias=tienda-online-v2')) as CatalogRow[];
    expect(catalog.length).toBeGreaterThan(0);
    const diff = (await resolveDemoRequest('GET', '/properties/tienda-online-v2/diff')) as WorkspaceDiff;
    expect(diff.live.tags).toHaveLength(7);
    expect(
      (await resolveDemoRequest('GET', '/properties/tienda-online-v2/pending-items')) as PendingItem[]
    ).toHaveLength(5);

    // Alias repetido o vacío se rechaza.
    await expect(
      resolveDemoRequest(
        'POST',
        `/properties/tienda-online-v2/rename`,
        JSON.stringify({ newAlias: 'tienda-online-v2' })
      )
    ).rejects.toThrow('distinto del actual');
  });

  it('editar el dominio reemplaza baseUrl sin tocar nada más (espejo de src/gtm/routes.ts POST .../base-url)', async () => {
    await resolveDemoRequest(
      'POST',
      `/properties/${DEMO_ALIAS_PRINCIPAL}/base-url`,
      JSON.stringify({ baseUrl: 'https://tienda-online-v2.demo/' })
    );

    const properties = (await resolveDemoRequest('GET', '/properties')) as Array<{
      alias: string;
      baseUrl: string | null;
    }>;
    const updated = properties.find((p) => p.alias === DEMO_ALIAS_PRINCIPAL)!;
    expect(updated.baseUrl).toBe('https://tienda-online-v2.demo/');

    await expect(
      resolveDemoRequest('POST', `/properties/${DEMO_ALIAS_PRINCIPAL}/base-url`, JSON.stringify({ baseUrl: '' }))
    ).rejects.toThrow('URL válida');
  });

  it('GET /organizations/my-roles y /active-property-counts devuelven lecturas neutras (ver cabecera de demo-data.ts)', async () => {
    const roles = await resolveDemoRequest('GET', '/organizations/my-roles');
    expect(roles).toEqual([]);
    const counts = await resolveDemoRequest('GET', '/organizations/active-property-counts');
    expect(counts).toEqual({});
  });

  it('POST /model-providers/:provider/available-models devuelve los modelos reales de cada proveedor', async () => {
    const claude = (await resolveDemoRequest('POST', '/model-providers/claude/available-models')) as Array<{
      id: string;
      recommended: boolean;
    }>;
    expect(claude[0]).toMatchObject({ id: 'claude-sonnet-5', recommended: true });

    const openai = (await resolveDemoRequest('POST', '/model-providers/openai/available-models')) as Array<{
      id: string;
    }>;
    expect(openai.map((model) => model.id)).toContain('gpt-4.1');
    expect(openai.some((model) => model.id.startsWith('claude'))).toBe(false);
  });

  it('POST /model-providers/openrouter/available-models espeja los mejores :free de src/ai/models-catalog.ts', async () => {
    const openrouter = (await resolveDemoRequest('POST', '/model-providers/openrouter/available-models')) as Array<{
      id: string;
      recommended: boolean;
    }>;
    expect(openrouter.map((model) => model.id)).toEqual([
      'nvidia/nemotron-3-ultra-550b-a55b:free',
      'nvidia/nemotron-3.5-lightning:free',
      'nvidia/nemotron-3-super-120b-a12b:free',
      'thinkingmachines/inkling:free',
      'google/gemma-4-31b-it:free',
    ]);
    expect(openrouter.find((model) => model.id === 'nvidia/nemotron-3-ultra-550b-a55b:free')?.recommended).toBe(true);
  });

  it('GET /catalog filtra por sinceDate/untilDate (DateRangeFilter de src/catalog/routes.ts)', async () => {
    const all = await catalogFor();
    const oldest = all.reduce((min, row) => (row.publishedAt < min ? row.publishedAt : min), all[0].publishedAt);
    const newest = all.reduce((max, row) => (row.publishedAt > max ? row.publishedAt : max), all[0].publishedAt);

    // Ventana que solo contiene la fila más nueva.
    const sinceOnly = await catalogFor(`&sinceDate=${encodeURIComponent(newest)}`);
    const inWindow = sinceOnly.filter((row) => row.publishedAt >= newest && row.publishedAt <= newest);
    expect(inWindow.length).toBe(sinceOnly.length);

    // Ventana que excluye la fila más vieja.
    const untilOldPlusOne = await catalogFor(`&untilDate=${encodeURIComponent(oldest)}`);
    expect(untilOldPlusOne.length).toBeLessThan(all.length);
  });
});

describe('resolveDemoRequest — Fase 3 de la auditoría del sandbox: lecturas neutras nuevas', () => {
  it('GET /organizations/active/google-connection devuelve "sin conectar" — nunca finge una conexión real', async () => {
    const connection = await resolveDemoRequest('GET', '/organizations/active/google-connection');
    expect(connection).toEqual({ connected: false });
  });

  it('GET /config/auth-providers devuelve el mismo shape real, en false (sin OAuth simulado)', async () => {
    const providers = await resolveDemoRequest('GET', '/config/auth-providers');
    expect(providers).toEqual({ google: false, googleOrgAdmin: false });
  });

  it('GET /auth-extra/google-account devuelve "sin vincular" — nunca finge una cuenta de Google de login real', async () => {
    const link = await resolveDemoRequest('GET', '/auth-extra/google-account');
    expect(link).toEqual({ connected: false });
  });
});

describe('resolveDemoRequest — GET/POST/DELETE /organizations/:id/deletion-status|deletion-request (Fase 3)', () => {
  it('sin ningún pedido, el estado es neutro y cuenta las propiedades reales de la demo', async () => {
    const status = (await resolveDemoRequest('GET', '/organizations/org-cualquiera/deletion-status')) as {
      pendingDeletion: boolean;
      requestedAt: string | null;
      daysUntilDeletion: number | null;
      propertyCount: number;
    };
    expect(status).toEqual({ pendingDeletion: false, requestedAt: null, daysUntilDeletion: null, propertyCount: 2 });
  });

  it('pedir la eliminación desconecta las propiedades conectadas y deja el estado "pendiente" (espejo de organization-deletion.ts, nunca borra)', async () => {
    const result = (await resolveDemoRequest('POST', '/organizations/org-cualquiera/deletion-request')) as {
      deleted: false;
      requestedAt: string;
      daysUntilDeletion: number;
      disconnected: string[];
      revokeFailures: string[];
    };
    expect(result.deleted).toBe(false);
    expect(result.daysUntilDeletion).toBe(90);
    expect(result.disconnected.sort()).toEqual(['landing-campanas', 'tienda-online'].sort());
    expect(result.revokeFailures).toEqual([]);

    expect(await resolveDemoRequest('GET', '/properties')).toEqual([]);
    const disconnected = (await resolveDemoRequest('GET', '/properties/disconnected')) as Array<{ alias: string }>;
    expect(disconnected.map((p) => p.alias).sort()).toEqual(['landing-campanas', 'tienda-online'].sort());

    const status = (await resolveDemoRequest('GET', '/organizations/org-cualquiera/deletion-status')) as {
      pendingDeletion: boolean;
      daysUntilDeletion: number | null;
      propertyCount: number;
    };
    expect(status.pendingDeletion).toBe(true);
    expect(status.daysUntilDeletion).toBe(90);
    expect(status.propertyCount).toBe(2);
  });

  it('cancelar el pedido vuelve el estado a neutro pero NO reconecta las propiedades (decisión explícita real)', async () => {
    await resolveDemoRequest('POST', '/organizations/org-cualquiera/deletion-request');

    const cancelled = await resolveDemoRequest('DELETE', '/organizations/org-cualquiera/deletion-request');
    expect(cancelled).toEqual({ cancelled: true });

    const status = (await resolveDemoRequest('GET', '/organizations/org-cualquiera/deletion-status')) as {
      pendingDeletion: boolean;
    };
    expect(status.pendingDeletion).toBe(false);
    expect(await resolveDemoRequest('GET', '/properties')).toEqual([]);
  });
});

describe('Seed avanzado del sandbox (Fase 3 de la auditoría del sandbox)', () => {
  it('el historial de tienda-online ya trae un rollback y un borrado pendiente en la carga inicial, sin interactuar', async () => {
    const history = (await resolveDemoRequest('GET', `/properties/${DEMO_ALIAS_PRINCIPAL}/publish-history`)) as Array<{
      id: string;
      isRollback: boolean;
      rolledBackFromVersionId: string | null;
      deletedAt: string | null;
      daysUntilDeletion: number | null;
    }>;

    const rollback = history.find((entry) => entry.isRollback);
    expect(rollback).toBeDefined();
    expect(rollback?.rolledBackFromVersionId).toBe('10');

    const pendingDeletion = history.find((entry) => entry.deletedAt !== null);
    expect(pendingDeletion).toBeDefined();
    expect(pendingDeletion?.daysUntilDeletion).toBeGreaterThan(0);
    expect(pendingDeletion?.daysUntilDeletion).toBeLessThanOrEqual(30);
  });

  it('el panel de Miembros ya tiene un accessGrant admin por propiedad en la carga inicial', async () => {
    const grantsTienda = (await resolveDemoRequest('GET', `/properties/${DEMO_ALIAS_PRINCIPAL}/access`)) as Array<{
      role: string;
    }>;
    expect(grantsTienda).toHaveLength(1);
    expect(grantsTienda[0].role).toBe('admin');

    const grantsLanding = (await resolveDemoRequest('GET', '/properties/landing-campanas/access')) as Array<{
      role: string;
    }>;
    expect(grantsLanding).toHaveLength(1);
  });

  it('GET /properties/:alias/my-role deriva del accessGrant sembrado en vez de estar fijo en "admin" (Fase 5)', async () => {
    const initial = (await resolveDemoRequest('GET', `/properties/${DEMO_ALIAS_PRINCIPAL}/my-role`)) as {
      role: string;
    };
    expect(initial.role).toBe('admin');

    await resolveDemoRequest(
      'POST',
      `/properties/${DEMO_ALIAS_PRINCIPAL}/access`,
      JSON.stringify({ userId: 'demo-user', role: 'viewer' })
    );
    const afterDowngrade = (await resolveDemoRequest('GET', `/properties/${DEMO_ALIAS_PRINCIPAL}/my-role`)) as {
      role: string;
    };
    expect(afterDowngrade.role).toBe('viewer');
  });

  it('las preferencias de notificación ya vienen con un email pre-cargado (Ajustes → Notificaciones no arranca vacío)', async () => {
    const prefs = (await resolveDemoRequest('GET', '/users/cualquier-userId/notification-preferences')) as {
      email: string | null;
      notifyApprovalReady: boolean;
      notifyPublished: boolean;
      notifyGa4Alerts: boolean;
    };
    expect(prefs.email).toBe('demo@ejemplo.com');
    expect(prefs.notifyApprovalReady).toBe(true);
    expect(prefs.notifyPublished).toBe(true);
    expect(prefs.notifyGa4Alerts).toBe(true);
  });

  it('PUT /users/:userId/notification-preferences guarda notifyGa4Alerts (Monitoreo GA4, Fase 4)', async () => {
    await resolveDemoRequest(
      'PUT',
      '/users/cualquier-userId/notification-preferences',
      JSON.stringify({
        email: 'demo@ejemplo.com',
        notifyApprovalReady: true,
        notifyPublished: true,
        notifyGa4Alerts: false,
      })
    );
    const withAlertsOff = (await resolveDemoRequest('GET', '/users/cualquier-userId/notification-preferences')) as {
      notifyGa4Alerts: boolean;
    };
    expect(withAlertsOff.notifyGa4Alerts).toBe(false);
  });

  it('PUT /users/:userId/notification-preferences valida el formato de email como el backend (Fase 5)', async () => {
    await expect(
      resolveDemoRequest(
        'PUT',
        '/users/cualquier-userId/notification-preferences',
        JSON.stringify({ email: 'no-es-un-email', notifyApprovalReady: true, notifyPublished: true })
      )
    ).rejects.toThrow('correo principal no es válido');

    await expect(
      resolveDemoRequest(
        'PUT',
        '/users/cualquier-userId/notification-preferences',
        JSON.stringify({
          email: 'demo@ejemplo.com',
          secondaryEmail: 'tampoco-es-un-email',
          notifyApprovalReady: true,
          notifyPublished: true,
        })
      )
    ).rejects.toThrow('correo secundario no es válido');
  });

  it('PUT /users/:userId/notification-preferences guarda secondaryEmail: "" como null, nunca como string vacío (Fase 5)', async () => {
    await resolveDemoRequest(
      'PUT',
      '/users/cualquier-userId/notification-preferences',
      JSON.stringify({
        email: 'demo@ejemplo.com',
        secondaryEmail: 'segundo@ejemplo.com',
        notifyApprovalReady: true,
        notifyPublished: true,
      })
    );
    const withSecondary = (await resolveDemoRequest('GET', '/users/cualquier-userId/notification-preferences')) as {
      secondaryEmail: string | null;
    };
    expect(withSecondary.secondaryEmail).toBe('segundo@ejemplo.com');

    await resolveDemoRequest(
      'PUT',
      '/users/cualquier-userId/notification-preferences',
      JSON.stringify({
        email: 'demo@ejemplo.com',
        secondaryEmail: '',
        notifyApprovalReady: true,
        notifyPublished: true,
      })
    );
    const cleared = (await resolveDemoRequest('GET', '/users/cualquier-userId/notification-preferences')) as {
      secondaryEmail: string | null;
    };
    expect(cleared.secondaryEmail).toBeNull();
  });

  it('POST /users/:userId/chat con context monitoring responde DEMO_MONITORING_CHAT_NOTICE (GAP-1 del plan)', async () => {
    const chat = (await resolveDemoRequest(
      'POST',
      '/users/cualquier-userId/chat',
      JSON.stringify({ context: 'monitoring', messages: [] })
    )) as { text: string; toolCalls: unknown[]; toolResults: unknown[] };
    expect(chat.text).toBe(DEMO_MONITORING_CHAT_NOTICE);
    expect(chat.toolCalls).toEqual([]);
    expect(chat.toolResults).toEqual([]);
  });
});

describe('resolveDemoRequest — Monitoreo GA4 del sandbox (GAP-1)', () => {
  it('GET /ga4/health — una fila por propiedad con mapeo, conteos por severidad como el real', async () => {
    const overview = (await resolveDemoRequest('GET', '/ga4/health')) as Ga4OverviewEntry[];
    expect(overview).toHaveLength(2);

    const tienda = overview.find((entry) => entry.propertyAlias === DEMO_ALIAS_PRINCIPAL)!;
    expect(tienda.linkState).toBe('active');
    expect(tienda.collectorStale).toBe(false);
    expect(tienda.criticalCount).toBe(1);
    expect(tienda.attentionCount).toBe(1);
    expect(tienda.growthCount).toBe(1);
    expect(tienda.outOfSetCount).toBe(2);

    const landing = overview.find((entry) => entry.propertyAlias === 'landing-campanas')!;
    expect(landing.linkState).toBe('warning');
    expect(landing.criticalCount).toBe(0);
    expect(landing.attentionCount).toBe(0);
    expect(landing.growthCount).toBe(0);
  });

  it('GET /properties/:alias/ga4/health — detalle por evento con severidad derivada (severityForEventHealth)', async () => {
    const health = (await resolveDemoRequest(
      'GET',
      `/properties/${DEMO_ALIAS_PRINCIPAL}/ga4/health`
    )) as Ga4PropertyHealth;
    expect(health.propertyAlias).toBe(DEMO_ALIAS_PRINCIPAL);
    expect(health.dateHour).toMatch(/^\d{10}$/);
    const byName = new Map(health.events.map((event) => [event.eventName, event]));

    expect(byName.get('begin_checkout')?.severity).toBe('critical');
    expect(byName.get('add_to_cart')?.severity).toBe('attention');
    expect(byName.get('login')?.severity).toBe('growth');
    expect(byName.get('page_view')?.severity).toBe('normal');
    expect(byName.get('generate_lead')?.severity).toBeNull();
    expect(byName.get('page_view')?.outOfSetByCapacity).toBe(false);
    expect(byName.get('campaign_clicks')?.outOfSetByCapacity).toBe(true);
    expect(byName.get('form_send')?.outOfSetByCapacity).toBe(true);
    expect(byName.get('page_view')?.variationPct).toBeCloseTo(((8241 - 8010) / 8010) * 100, 5);
    expect(byName.get('purchase')?.variationPct).toBeCloseTo(((149 - 143) / 143) * 100, 5);
    expect(byName.get('generate_lead')?.variationPct).toBeNull();
  });

  it('GET /properties/no-existe/ga4/health — null sin mapeo (sin mapeo ≠ error)', async () => {
    expect(await resolveDemoRequest('GET', '/properties/no-existe/ga4/health')).toBeNull();
  });

  it('GET /ga4/health — una propiedad sin mapeo queda ausente del overview', async () => {
    const overview = (await resolveDemoRequest('GET', '/ga4/health')) as Ga4OverviewEntry[];
    expect(overview.find((entry) => entry.propertyAlias === 'no-existe')).toBeUndefined();
  });

  it('GET /properties/:alias/ga4/health/trend — serie determinista de un evento (refetchs repintan igual)', async () => {
    const first = (await resolveDemoRequest(
      'GET',
      `/properties/${DEMO_ALIAS_PRINCIPAL}/ga4/health/trend?eventName=purchase&hours=24`
    )) as Ga4TrendPoint[];
    const second = (await resolveDemoRequest(
      'GET',
      `/properties/${DEMO_ALIAS_PRINCIPAL}/ga4/health/trend?eventName=purchase&hours=24`
    )) as Ga4TrendPoint[];
    expect(second).toEqual(first);
    expect(first).toHaveLength(24);
    expect(first.every((point) => /^\d{10}$/.test(point.dateHour))).toBe(true);
    expect(first.every((point) => point.count >= 0)).toBe(true);
    expect(first[first.length - 1].count).toBeGreaterThan(0);
  });

  it('GET /properties/:alias/ga4/health/trend — default 48 puntos, tope 168, cronológico ascendente', async () => {
    const defaultSeries = (await resolveDemoRequest(
      'GET',
      `/properties/${DEMO_ALIAS_PRINCIPAL}/ga4/health/trend?eventName=purchase`
    )) as Ga4TrendPoint[];
    expect(defaultSeries).toHaveLength(48);

    const clamped = (await resolveDemoRequest(
      'GET',
      `/properties/${DEMO_ALIAS_PRINCIPAL}/ga4/health/trend?eventName=purchase&hours=999`
    )) as Ga4TrendPoint[];
    expect(clamped).toHaveLength(168);

    const dateHours = defaultSeries.map((point) => point.dateHour);
    expect(dateHours).toEqual([...dateHours].sort());

    const health = (await resolveDemoRequest(
      'GET',
      `/properties/${DEMO_ALIAS_PRINCIPAL}/ga4/health`
    )) as Ga4PropertyHealth;
    expect(defaultSeries[defaultSeries.length - 1].dateHour).toBe(health.dateHour);
  });

  it('GET /properties/:alias/ga4/health/trend — [] para una propiedad sin mapeo (solo tras validar eventName)', async () => {
    await expect(resolveDemoRequest('GET', '/properties/no-existe/ga4/health/trend')).rejects.toThrow(
      'Falta "eventName"'
    );
    expect(
      await resolveDemoRequest('GET', '/properties/no-existe/ga4/health/trend?eventName=purchase')
    ).toEqual([]);
  });

  it('GET /properties/:alias/ga4/health/trend — valida eventName como el real', async () => {
    await expect(resolveDemoRequest('GET', `/properties/${DEMO_ALIAS_PRINCIPAL}/ga4/health/trend`)).rejects.toThrow(
      'Falta "eventName"'
    );
  });

  it('GET /properties/:alias/ga4/metrics — métricas diarias + totals del rango inclusive', async () => {
    const metrics = (await resolveDemoRequest(
      'GET',
      `/properties/${DEMO_ALIAS_PRINCIPAL}/ga4/metrics?startDate=2026-09-01&endDate=2026-09-03`
    )) as Ga4PropertyMetrics;
    expect(metrics.propertyAlias).toBe(DEMO_ALIAS_PRINCIPAL);
    expect(metrics.dailyData).toHaveLength(3);
    expect(metrics.dailyData.every((day) => /^\d{4}-\d{2}-\d{2}$/.test(day.date))).toBe(true);
    expect(metrics.totalActiveUsers).toBe(metrics.dailyData.reduce((sum, day) => sum + day.activeUsers, 0));
    expect(metrics.totalSessions).toBe(metrics.dailyData.reduce((sum, day) => sum + day.sessions, 0));
    expect(metrics.totalRevenue).toBe(metrics.dailyData.reduce((sum, day) => sum + day.totalRevenue, 0));
    expect(metrics.totalConversions).toBe(metrics.dailyData.reduce((sum, day) => sum + day.conversions, 0));
  });

  it('GET /properties/:alias/ga4/metrics — valida las fechas como el real', async () => {
    await expect(resolveDemoRequest('GET', `/properties/${DEMO_ALIAS_PRINCIPAL}/ga4/metrics`)).rejects.toThrow(
      'Faltan "startDate" y "endDate"'
    );
  });

  it('GET /properties/:alias/ga4/metrics — GA4_NOT_FOUND sin mapeo (antes de validar fechas, como el real)', async () => {
    await expect(resolveDemoRequest('GET', '/properties/no-existe/ga4/metrics?startDate=a&endDate=b')).rejects.toThrow(
      'Mapeo GA4 no encontrado para esta propiedad'
    );
  });

  it('GET /properties/:alias/ga4/segments — distribución de device de un evento', async () => {
    const segments = (await resolveDemoRequest(
      'GET',
      `/properties/${DEMO_ALIAS_PRINCIPAL}/ga4/segments?eventName=purchase`
    )) as Ga4EventSegmentation;
    expect(segments.eventName).toBe('purchase');
    expect(segments.byDevice[0].count).toBeGreaterThanOrEqual(segments.byDevice[segments.byDevice.length - 1].count);
    expect(segments.byPlatform).toEqual([{ name: 'web', count: 149 }]);
  });

  it('GET /properties/:alias/ga4/segments — valida eventName como el real', async () => {
    await expect(resolveDemoRequest('GET', `/properties/${DEMO_ALIAS_PRINCIPAL}/ga4/segments`)).rejects.toThrow(
      'Falta "eventName"'
    );
  });

  it('GET /properties/:alias/ga4/segments — GA4_NOT_FOUND sin mapeo como el real', async () => {
    await expect(
      resolveDemoRequest('GET', '/properties/no-existe/ga4/segments?eventName=purchase')
    ).rejects.toThrow('Mapeo GA4 no encontrado para esta propiedad');
  });
});

describe('resolveDemoRequest — POST /properties/:alias/description (GAP-3)', () => {
  it('guarda la descripción y la persiste en el estado (seed de tienda-online ya viene con descripción)', async () => {
    const updated = (await resolveDemoRequest(
      'POST',
      `/properties/${DEMO_ALIAS_PRINCIPAL}/description`,
      JSON.stringify({ description: 'Tienda principal del sandbox' })
    )) as GtmProperty;
    expect(updated.description).toBe('Tienda principal del sandbox');
    const fresh = (await resolveDemoRequest('GET', '/properties')) as GtmProperty[];
    expect(fresh.find((property) => property.alias === DEMO_ALIAS_PRINCIPAL)?.description).toBe(
      'Tienda principal del sandbox'
    );
  });

  it('acepta descripción vacía igual que el backend (z.string().max(2000), sin min)', async () => {
    const updated = (await resolveDemoRequest(
      'POST',
      `/properties/${DEMO_ALIAS_PRINCIPAL}/description`,
      JSON.stringify({ description: '' })
    )) as GtmProperty;
    expect(updated.description).toBe('');
  });

  it('guarda whitespace tal cual, sin trim — ídem descriptionBodySchema (a diferencia del PUT de catálogo)', async () => {
    const updated = (await resolveDemoRequest(
      'POST',
      `/properties/${DEMO_ALIAS_PRINCIPAL}/description`,
      JSON.stringify({ description: '   ' })
    )) as GtmProperty;
    expect(updated.description).toBe('   ');
  });

  it('rechaza más de 2000 caracteres con el mismo tope que descriptionBodySchema', async () => {
    await expect(
      resolveDemoRequest(
        'POST',
        `/properties/${DEMO_ALIAS_PRINCIPAL}/description`,
        JSON.stringify({ description: 'x'.repeat(2001) })
      )
    ).rejects.toThrow('La descripción no puede superar los 2000 caracteres');
  });
});

describe('resolveDemoRequest: plataformas de destino', () => {
  it('agrega, muestra como conectada, rechaza repetidas y quita', async () => {
    const base = `/properties/${DEMO_ALIAS_PRINCIPAL}`;
    const { consent } = (await resolveDemoRequest(
      'POST',
      `${base}/platform-consents`,
      JSON.stringify({ platform: 'ga4', platformId: 'G-TEST000001', alias: 'pruebas' })
    )) as { consent: { id: string } };

    const status = (await resolveDemoRequest('GET', `${base}/platform-status`)) as { platforms: Array<{ platform: string }> };
    expect(status.platforms.map((item) => item.platform)).toEqual(['ga4']);
    await expect(
      resolveDemoRequest('POST', `${base}/platform-consents`, JSON.stringify({ platform: 'ga4', platformId: 'G-TEST000001' }))
    ).rejects.toThrow('Ya existe');

    await resolveDemoRequest('DELETE', `${base}/platform-consents/${consent.id}`);
    const after = (await resolveDemoRequest('GET', `${base}/platform-status`)) as { platforms: unknown[] };
    expect(after.platforms).toEqual([]);
  });
});
