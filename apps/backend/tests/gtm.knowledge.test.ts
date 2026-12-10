/**
 * "Knowledge" (apps/backend/src/gtm/knowledge.ts) — vocabulario GLOBAL de
 * la organización, independiente de `event_contracts`/
 * `published_events_catalog`. Ver el comentario de `knowledge_events`/
 * `knowledge_parameters` en db/schema.ts.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { db } from '../src/db/client.js';
import { knowledgeEventParameters, organization } from '../src/db/schema.js';
import {
  listKnowledge,
  createKnowledgeEvent,
  updateKnowledgeEvent,
  deleteKnowledgeEvent,
  createKnowledgeParameter,
  updateKnowledgeParameter,
  deleteKnowledgeParameter,
  addEventParameter,
  removeEventParameter,
  setEventParameterOptional,
  MAX_KNOWLEDGE_EVENTS,
  MAX_KNOWLEDGE_PARAMETERS,
} from '../src/gtm/knowledge.js';

const ORG_ID = 'org-knowledge-test';
const OTHER_ORG_ID = 'org-knowledge-other-test';

beforeAll(async () => {
  await db.insert(organization).values([
    { id: ORG_ID, name: 'Org knowledge', slug: ORG_ID, createdAt: new Date() },
    { id: OTHER_ORG_ID, name: 'Org knowledge ajena', slug: OTHER_ORG_ID, createdAt: new Date() },
  ]);
});

describe('listKnowledge', () => {
  it('sin filas configuradas, devuelve listas vacías', async () => {
    await expect(listKnowledge('org-knowledge-sin-nada')).resolves.toEqual({ events: [], parameters: [] });
  });

  it('un evento recién creado, sin asociar nada, lista `parameters: []`', async () => {
    const orgId = 'org-knowledge-lista-vacia';
    await db.insert(organization).values({ id: orgId, name: 'Org lista vacía', slug: orgId, createdAt: new Date() });
    await createKnowledgeEvent(orgId, { name: 'purchase', description: 'compra confirmada' });

    const { events } = await listKnowledge(orgId);
    expect(events).toMatchObject([{ name: 'purchase', parameters: [] }]);
  });
});

describe('createKnowledgeEvent / updateKnowledgeEvent / deleteKnowledgeEvent', () => {
  it('crea un evento y lo lista', async () => {
    const created = await createKnowledgeEvent(ORG_ID, { name: 'purchase', description: 'compra confirmada' });
    expect(created).toMatchObject({ name: 'purchase', description: 'compra confirmada' });

    const { events } = await listKnowledge(ORG_ID);
    expect(events.some((e) => e.id === created.id)).toBe(true);
  });

  it('edita un evento existente', async () => {
    const created = await createKnowledgeEvent(ORG_ID, { name: 'view_item', description: 'vio un producto' });
    const updated = await updateKnowledgeEvent(ORG_ID, created.id, {
      name: 'view_item',
      description: 'vio la ficha de un producto',
    });
    expect(updated.description).toBe('vio la ficha de un producto');
  });

  it('rechaza editar un evento de OTRA organización — nunca muta la fila antes de chequear', async () => {
    const ajeno = await createKnowledgeEvent(OTHER_ORG_ID, { name: 'ajeno', description: 'de otra org' });

    await expect(
      updateKnowledgeEvent(ORG_ID, ajeno.id, { name: 'hackeado', description: 'no debería pasar' })
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });

    const [stillAjeno] = (await listKnowledge(OTHER_ORG_ID)).events.filter((e) => e.id === ajeno.id);
    expect(stillAjeno).toMatchObject({ name: 'ajeno', description: 'de otra org' });
  });

  it('borra un evento', async () => {
    const created = await createKnowledgeEvent(ORG_ID, { name: 'temporal', description: 'para borrar' });
    await deleteKnowledgeEvent(ORG_ID, created.id);
    const { events } = await listKnowledge(ORG_ID);
    expect(events.some((e) => e.id === created.id)).toBe(false);
  });

  it('rechaza borrar un evento de otra organización', async () => {
    const ajeno = await createKnowledgeEvent(OTHER_ORG_ID, { name: 'ajeno-2', description: 'de otra org' });
    await expect(deleteKnowledgeEvent(ORG_ID, ajeno.id)).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
  });

  it('rechaza crear un evento con un nombre ya usado en la misma organización (case-insensitive)', async () => {
    await createKnowledgeEvent(ORG_ID, { name: 'add_to_cart', description: 'agregó al carrito' });
    await expect(
      createKnowledgeEvent(ORG_ID, { name: 'Add_To_Cart', description: 'otra descripción' })
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
  });

  it('rechaza editar un evento a un nombre usado por OTRO evento de la misma organización', async () => {
    await createKnowledgeEvent(ORG_ID, { name: 'checkout_started', description: 'inició el checkout' });
    const other = await createKnowledgeEvent(ORG_ID, { name: 'otro_evento', description: 'algo distinto' });
    await expect(
      updateKnowledgeEvent(ORG_ID, other.id, { name: 'checkout_started', description: 'lo que sea' })
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
  });

  it('editar un evento sin cambiar su nombre no se rechaza a sí mismo como duplicado', async () => {
    const created = await createKnowledgeEvent(ORG_ID, { name: 'sin_cambios', description: 'original' });
    const updated = await updateKnowledgeEvent(ORG_ID, created.id, { name: 'sin_cambios', description: 'editado' });
    expect(updated.description).toBe('editado');
  });

  it('el mismo nombre en OTRA organización no cuenta como duplicado', async () => {
    await createKnowledgeEvent(ORG_ID, { name: 'nombre_compartido', description: 'de esta org' });
    await expect(
      createKnowledgeEvent(OTHER_ORG_ID, { name: 'nombre_compartido', description: 'de la otra org' })
    ).resolves.toMatchObject({ name: 'nombre_compartido' });
  });

  it('rechaza crear un evento nuevo al llegar al tope', async () => {
    const orgId = 'org-knowledge-tope-eventos';
    await db.insert(organization).values({ id: orgId, name: 'Org tope eventos', slug: orgId, createdAt: new Date() });
    for (let i = 0; i < MAX_KNOWLEDGE_EVENTS; i++) {
      await createKnowledgeEvent(orgId, { name: `evento_${i}`, description: 'relleno' });
    }
    await expect(createKnowledgeEvent(orgId, { name: 'uno_de_mas', description: 'no debería entrar' })).rejects.toMatchObject(
      { code: 'VALIDATION_ERROR' }
    );
  });
});

describe('createKnowledgeParameter / updateKnowledgeParameter / deleteKnowledgeParameter', () => {
  it('crea, edita y borra un parámetro', async () => {
    const created = await createKnowledgeParameter(ORG_ID, { name: 'value', description: 'monto en la moneda local' });
    expect(created).toMatchObject({ name: 'value' });

    const updated = await updateKnowledgeParameter(ORG_ID, created.id, {
      name: 'value',
      description: 'monto numérico, sin símbolo de moneda',
    });
    expect(updated.description).toBe('monto numérico, sin símbolo de moneda');

    await deleteKnowledgeParameter(ORG_ID, created.id);
    const { parameters } = await listKnowledge(ORG_ID);
    expect(parameters.some((p) => p.id === created.id)).toBe(false);
  });

  it('sin `type`, el parámetro queda con `type: null` (nunca obligatorio retroactivamente)', async () => {
    const created = await createKnowledgeParameter(ORG_ID, { name: 'sin_tipo', description: 'sin tipo definido' });
    expect(created.type).toBeNull();
  });

  it('crea y edita un parámetro con `type`', async () => {
    const created = await createKnowledgeParameter(ORG_ID, {
      name: 'value',
      description: 'monto en la moneda local',
      type: 'currency',
    });
    expect(created.type).toBe('currency');

    const updated = await updateKnowledgeParameter(ORG_ID, created.id, {
      name: 'value',
      description: 'monto en la moneda local',
      type: 'number',
    });
    expect(updated.type).toBe('number');
  });

  it('rechaza crear un parámetro con un nombre ya usado en la misma organización (case-insensitive)', async () => {
    await createKnowledgeParameter(ORG_ID, { name: 'currency', description: 'código ISO de moneda' });
    await expect(
      createKnowledgeParameter(ORG_ID, { name: 'Currency', description: 'otra descripción' })
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
  });

  it('rechaza editar un parámetro a un nombre usado por OTRO parámetro de la misma organización', async () => {
    await createKnowledgeParameter(ORG_ID, { name: 'quantity', description: 'cantidad de items' });
    const other = await createKnowledgeParameter(ORG_ID, { name: 'otro_parametro', description: 'algo distinto' });
    await expect(
      updateKnowledgeParameter(ORG_ID, other.id, { name: 'quantity', description: 'lo que sea' })
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
  });

  it('editar un parámetro sin cambiar su nombre no se rechaza a sí mismo como duplicado', async () => {
    const created = await createKnowledgeParameter(ORG_ID, { name: 'sin_cambios_param', description: 'original' });
    const updated = await updateKnowledgeParameter(ORG_ID, created.id, {
      name: 'sin_cambios_param',
      description: 'editado',
    });
    expect(updated.description).toBe('editado');
  });

  it('rechaza crear un parámetro nuevo al llegar al tope', async () => {
    const orgId = 'org-knowledge-tope-parametros';
    await db.insert(organization).values({ id: orgId, name: 'Org tope parámetros', slug: orgId, createdAt: new Date() });
    for (let i = 0; i < MAX_KNOWLEDGE_PARAMETERS; i++) {
      await createKnowledgeParameter(orgId, { name: `param_${i}`, description: 'relleno' });
    }
    await expect(
      createKnowledgeParameter(orgId, { name: 'uno_de_mas', description: 'no debería entrar' })
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
  });
});

describe('addEventParameter / removeEventParameter', () => {
  it('asocia un parámetro global a un evento — listKnowledge lo arma embebido', async () => {
    const event = await createKnowledgeEvent(ORG_ID, { name: 'refund', description: 'reembolso' });
    const parameter = await createKnowledgeParameter(ORG_ID, { name: 'refund_amount', description: 'monto devuelto' });

    await addEventParameter(ORG_ID, event.id, parameter.id);

    const { events } = await listKnowledge(ORG_ID);
    const found = events.find((e) => e.id === event.id);
    expect(found?.parameters).toMatchObject([{ id: parameter.id, name: 'refund_amount' }]);
  });

  it('el mismo parámetro se puede asociar a MÁS DE UN evento (vocabulario global reusable)', async () => {
    const eventA = await createKnowledgeEvent(ORG_ID, { name: 'add_to_wishlist', description: 'agregó a favoritos' });
    const eventB = await createKnowledgeEvent(ORG_ID, { name: 'remove_from_wishlist', description: 'sacó de favoritos' });
    const parameter = await createKnowledgeParameter(ORG_ID, { name: 'wishlist_item_id', description: 'id del item' });

    await addEventParameter(ORG_ID, eventA.id, parameter.id);
    await addEventParameter(ORG_ID, eventB.id, parameter.id);

    const { events } = await listKnowledge(ORG_ID);
    expect(events.find((e) => e.id === eventA.id)?.parameters).toMatchObject([{ id: parameter.id }]);
    expect(events.find((e) => e.id === eventB.id)?.parameters).toMatchObject([{ id: parameter.id }]);
  });

  it('asociar el mismo parámetro dos veces es idempotente (no revienta, no lo duplica)', async () => {
    const event = await createKnowledgeEvent(ORG_ID, { name: 'idempotente', description: 'para el test' });
    const parameter = await createKnowledgeParameter(ORG_ID, { name: 'param_idempotente', description: 'relleno' });

    await addEventParameter(ORG_ID, event.id, parameter.id);
    await addEventParameter(ORG_ID, event.id, parameter.id);

    const { events } = await listKnowledge(ORG_ID);
    expect(events.find((e) => e.id === event.id)?.parameters).toHaveLength(1);
  });

  it('rechaza asociar un eventId de OTRA organización', async () => {
    const ajenoEvent = await createKnowledgeEvent(OTHER_ORG_ID, { name: 'evento_ajeno', description: 'de otra org' });
    const parameter = await createKnowledgeParameter(ORG_ID, { name: 'param_para_ajeno', description: 'relleno' });

    await expect(addEventParameter(ORG_ID, ajenoEvent.id, parameter.id)).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
    });
  });

  it('rechaza asociar un parameterId de OTRA organización', async () => {
    const event = await createKnowledgeEvent(ORG_ID, { name: 'evento_para_param_ajeno', description: 'relleno' });
    const ajenoParameter = await createKnowledgeParameter(OTHER_ORG_ID, {
      name: 'param_ajeno',
      description: 'de otra org',
    });

    await expect(addEventParameter(ORG_ID, event.id, ajenoParameter.id)).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
    });
  });

  it('desasocia un parámetro — el evento y el parámetro global siguen existiendo', async () => {
    const event = await createKnowledgeEvent(ORG_ID, { name: 'para_desasociar', description: 'relleno' });
    const parameter = await createKnowledgeParameter(ORG_ID, { name: 'param_desasociar', description: 'relleno' });
    await addEventParameter(ORG_ID, event.id, parameter.id);

    await removeEventParameter(ORG_ID, event.id, parameter.id);

    const { events, parameters } = await listKnowledge(ORG_ID);
    expect(events.find((e) => e.id === event.id)?.parameters).toEqual([]);
    expect(parameters.some((p) => p.id === parameter.id)).toBe(true);
  });

  it('borrar un evento limpia sus asociaciones (cascada) sin borrar el parámetro global', async () => {
    const event = await createKnowledgeEvent(ORG_ID, { name: 'para_borrar_con_asociacion', description: 'relleno' });
    const parameter = await createKnowledgeParameter(ORG_ID, {
      name: 'param_sobrevive_borrado_evento',
      description: 'relleno',
    });
    await addEventParameter(ORG_ID, event.id, parameter.id);

    await deleteKnowledgeEvent(ORG_ID, event.id);

    const { parameters } = await listKnowledge(ORG_ID);
    expect(parameters.some((p) => p.id === parameter.id)).toBe(true);
  });

  it('borrar un parámetro global lo desasocia de TODOS los eventos que lo usaban (cascada)', async () => {
    const eventA = await createKnowledgeEvent(ORG_ID, { name: 'usa_param_borrado_a', description: 'relleno' });
    const eventB = await createKnowledgeEvent(ORG_ID, { name: 'usa_param_borrado_b', description: 'relleno' });
    const parameter = await createKnowledgeParameter(ORG_ID, { name: 'param_a_borrar', description: 'relleno' });
    await addEventParameter(ORG_ID, eventA.id, parameter.id);
    await addEventParameter(ORG_ID, eventB.id, parameter.id);

    await deleteKnowledgeParameter(ORG_ID, parameter.id);

    const { events } = await listKnowledge(ORG_ID);
    expect(events.find((e) => e.id === eventA.id)?.parameters).toEqual([]);
    expect(events.find((e) => e.id === eventB.id)?.parameters).toEqual([]);
  });

  it('addEventParameter sin isOptional queda obligatorio (isOptional: false) por default', async () => {
    const event = await createKnowledgeEvent(ORG_ID, { name: 'evento_isoptional_default', description: 'relleno' });
    const parameter = await createKnowledgeParameter(ORG_ID, { name: 'param_isoptional_default', description: 'relleno' });
    await addEventParameter(ORG_ID, event.id, parameter.id);

    const { events } = await listKnowledge(ORG_ID);
    expect(events.find((e) => e.id === event.id)?.parameters).toMatchObject([{ id: parameter.id, isOptional: false }]);
  });

  it('addEventParameter con isOptional: true lo persiste', async () => {
    const event = await createKnowledgeEvent(ORG_ID, { name: 'evento_isoptional_true', description: 'relleno' });
    const parameter = await createKnowledgeParameter(ORG_ID, { name: 'param_isoptional_true', description: 'relleno' });
    await addEventParameter(ORG_ID, event.id, parameter.id, true);

    const { events } = await listKnowledge(ORG_ID);
    expect(events.find((e) => e.id === event.id)?.parameters).toMatchObject([{ id: parameter.id, isOptional: true }]);
  });

  it('setEventParameterOptional cambia isOptional de una asociación ya existente, sin desasociar', async () => {
    const event = await createKnowledgeEvent(ORG_ID, { name: 'evento_set_optional', description: 'relleno' });
    const parameter = await createKnowledgeParameter(ORG_ID, { name: 'param_set_optional', description: 'relleno' });
    await addEventParameter(ORG_ID, event.id, parameter.id, false);

    await setEventParameterOptional(ORG_ID, event.id, parameter.id, true);

    const { events } = await listKnowledge(ORG_ID);
    expect(events.find((e) => e.id === event.id)?.parameters).toMatchObject([{ id: parameter.id, isOptional: true }]);
  });

  it('setEventParameterOptional sobre un evento "ecommerce" rechaza (no se puede tocar sus asociaciones)', async () => {
    const locked = await createKnowledgeEvent(ORG_ID, { name: 'evento_set_optional_locked', description: 'relleno' }, 'ecommerce');
    const parameter = await createKnowledgeParameter(ORG_ID, { name: 'param_set_optional_locked', description: 'relleno' });
    await db.insert(knowledgeEventParameters).values({ organizationId: ORG_ID, eventId: locked.id, parameterId: parameter.id });

    await expect(setEventParameterOptional(ORG_ID, locked.id, parameter.id, true)).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
    });
  });
});

describe('protección por protectionLevel (sembrado por defecto, ver knowledge-seed.ts)', () => {
  it('un evento nuevo, sin pasar protectionLevel, siempre queda en "custom" (nunca se crea "ecommerce"/"standard" desde la API)', async () => {
    const created = await createKnowledgeEvent(ORG_ID, { name: 'evento_default_custom', description: 'relleno' });
    expect(created.protectionLevel).toBe('custom');
  });

  it('evento "ecommerce": rechaza update, delete, addEventParameter y removeEventParameter', async () => {
    const locked = await createKnowledgeEvent(ORG_ID, { name: 'purchase_locked', description: 'compra' }, 'ecommerce');
    const parameter = await createKnowledgeParameter(ORG_ID, { name: 'param_para_locked', description: 'relleno' });

    await expect(
      updateKnowledgeEvent(ORG_ID, locked.id, { name: 'x', description: 'y' })
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    await expect(deleteKnowledgeEvent(ORG_ID, locked.id)).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    await expect(addEventParameter(ORG_ID, locked.id, parameter.id)).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    await expect(removeEventParameter(ORG_ID, locked.id, parameter.id)).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
    });
  });

  it('evento "standard": permite update, addEventParameter y removeEventParameter, pero rechaza delete', async () => {
    const standard = await createKnowledgeEvent(ORG_ID, { name: 'login_standard', description: 'login' }, 'standard');
    const parameter = await createKnowledgeParameter(ORG_ID, { name: 'param_para_standard', description: 'relleno' });

    const updated = await updateKnowledgeEvent(ORG_ID, standard.id, { name: 'login_standard', description: 'editado' });
    expect(updated.description).toBe('editado');

    await addEventParameter(ORG_ID, standard.id, parameter.id);
    const { events } = await listKnowledge(ORG_ID);
    expect(events.find((e) => e.id === standard.id)?.parameters).toMatchObject([{ id: parameter.id }]);

    await removeEventParameter(ORG_ID, standard.id, parameter.id);
    await expect(deleteKnowledgeEvent(ORG_ID, standard.id)).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
  });

  it('evento "custom": edita y borra sin ninguna restricción, igual que antes de este campo', async () => {
    const custom = await createKnowledgeEvent(ORG_ID, { name: 'custom_libre', description: 'relleno' }, 'custom');
    await updateKnowledgeEvent(ORG_ID, custom.id, { name: 'custom_libre', description: 'editado' });
    await deleteKnowledgeEvent(ORG_ID, custom.id);
    const { events } = await listKnowledge(ORG_ID);
    expect(events.some((e) => e.id === custom.id)).toBe(false);
  });

  it('un parámetro OBLIGATORIO (isOptional: false) en un evento "ecommerce" queda de solo lectura completo: rechaza renombrar, editar descripción/tipo, y borrar', async () => {
    const locked = await createKnowledgeEvent(ORG_ID, { name: 'add_to_cart_locked', description: 'carrito' }, 'ecommerce');
    const parameter = await createKnowledgeParameter(ORG_ID, { name: 'item_category_locked', description: 'categoría del producto' });
    // La asociación la deja la siembra (ver knowledge-seed.ts), nunca addEventParameter (que ya rechaza tocar un
    // evento 'ecommerce') — se inserta directo para reproducir el estado real. isOptional: false (default) = obligatorio.
    await db.insert(knowledgeEventParameters).values({ organizationId: ORG_ID, eventId: locked.id, parameterId: parameter.id });

    await expect(
      updateKnowledgeParameter(ORG_ID, parameter.id, { name: 'otro_nombre', description: parameter.description })
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    // También bloquea editar SOLO la descripción/tipo, sin tocar el nombre — protegido es de solo lectura completo.
    await expect(
      updateKnowledgeParameter(ORG_ID, parameter.id, {
        name: 'item_category_locked',
        description: 'descripción nueva',
        type: 'text',
      })
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    await expect(deleteKnowledgeParameter(ORG_ID, parameter.id)).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
  });

  it('un parámetro OPCIONAL (isOptional: true) en TODOS los eventos ecommerce que lo usan no queda protegido — se puede editar y borrar', async () => {
    const locked = await createKnowledgeEvent(ORG_ID, { name: 'add_to_cart_locked_2', description: 'carrito' }, 'ecommerce');
    const parameter = await createKnowledgeParameter(ORG_ID, { name: 'item_id_opcional', description: 'id del producto' });
    await db.insert(knowledgeEventParameters).values({
      organizationId: ORG_ID,
      eventId: locked.id,
      parameterId: parameter.id,
      isOptional: true,
    });

    const updated = await updateKnowledgeParameter(ORG_ID, parameter.id, {
      name: 'item_id_opcional_renombrado',
      description: 'descripción nueva',
    });
    expect(updated.name).toBe('item_id_opcional_renombrado');
    await deleteKnowledgeParameter(ORG_ID, parameter.id);
  });

  it('un parámetro usado solo por eventos "standard"/"custom" no tiene ninguna restricción', async () => {
    const standard = await createKnowledgeEvent(ORG_ID, { name: 'login_standard_2', description: 'login' }, 'standard');
    const parameter = await createKnowledgeParameter(ORG_ID, { name: 'method_standard', description: 'medio usado' });
    await addEventParameter(ORG_ID, standard.id, parameter.id);

    const updated = await updateKnowledgeParameter(ORG_ID, parameter.id, {
      name: 'method_standard_renombrado',
      description: parameter.description,
    });
    expect(updated.name).toBe('method_standard_renombrado');
    await deleteKnowledgeParameter(ORG_ID, parameter.id);
  });
});
