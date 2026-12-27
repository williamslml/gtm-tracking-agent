/** Contenido inicial de Knowledge. */
import { describe, expect, it } from 'vitest';
import { listKnowledge, MAX_KNOWLEDGE_EVENTS, MAX_KNOWLEDGE_PARAMETERS } from '../src/gtm/knowledge.js';
import { isOptionalParameter as isOptional, KNOWLEDGE_SEED_EVENTS, KNOWLEDGE_SEED_PARAMETERS, parameterName as nameOf } from '../src/gtm/knowledge-seed.js';

describe('KNOWLEDGE_SEED_EVENTS / KNOWLEDGE_SEED_PARAMETERS (validación estática de los datos)', () => {
  it('tiene exactamente 55 eventos y 32 parámetros y entra en los topes', () => {
    expect(KNOWLEDGE_SEED_EVENTS).toHaveLength(55);
    expect(KNOWLEDGE_SEED_PARAMETERS).toHaveLength(32);
    expect(KNOWLEDGE_SEED_EVENTS.length).toBeLessThanOrEqual(MAX_KNOWLEDGE_EVENTS);
    expect(KNOWLEDGE_SEED_PARAMETERS.length).toBeLessThanOrEqual(MAX_KNOWLEDGE_PARAMETERS);
  });

  it('ninguna descripción lleva frases de ejemplo ni la prosa redundante "Evento simple"', () => {
    const descriptions = [
      ...KNOWLEDGE_SEED_EVENTS.map((e) => e.description),
      ...KNOWLEDGE_SEED_PARAMETERS.map((p) => p.description),
    ];
    for (const description of descriptions) {
      expect(description).not.toMatch(/Ejemplo:|\bpor ejemplo\b|\(ej:|Evento simple|[()]/i);
    }
  });

  it('ninguna descripción supera los 50 caracteres ni alude a la palabra "evento"', () => {
    const descriptions = [
      ...KNOWLEDGE_SEED_EVENTS.map((e) => e.description),
      ...KNOWLEDGE_SEED_PARAMETERS.map((p) => p.description),
    ];
    for (const description of descriptions) {
      expect(description.length).toBeLessThanOrEqual(50);
      expect(description).not.toMatch(/evento/i);
    }
  });

  it('15 eventos "ecommerce", 13 "standard", 27 "custom"', () => {
    const byLevel = (level: string) => KNOWLEDGE_SEED_EVENTS.filter((e) => e.protectionLevel === level).length;
    expect(byLevel('ecommerce')).toBe(15);
    expect(byLevel('standard')).toBe(13);
    expect(byLevel('custom')).toBe(27);
  });

  it('nombres de eventos únicos (case-insensitive)', () => {
    const normalized = KNOWLEDGE_SEED_EVENTS.map((e) => e.name.toLowerCase());
    expect(new Set(normalized).size).toBe(normalized.length);
  });

  it('nombres de parámetros únicos (case-insensitive)', () => {
    const normalized = KNOWLEDGE_SEED_PARAMETERS.map((p) => p.name.toLowerCase());
    expect(new Set(normalized).size).toBe(normalized.length);
  });

  it('todo parámetro de cada evento resuelve a un parámetro real del seed', () => {
    const parameterNames = new Set(KNOWLEDGE_SEED_PARAMETERS.map((p) => p.name));
    for (const event of KNOWLEDGE_SEED_EVENTS) {
      for (const parameter of event.parameters) {
        expect(parameterNames.has(nameOf(parameter))).toBe(true);
      }
    }
  });

  it('user_id/login_status/customer_type (Propiedades de Usuario) no están asociados a ningún evento', () => {
    const userProperties = ['user_id', 'login_status', 'customer_type'];
    for (const event of KNOWLEDGE_SEED_EVENTS) {
      const names = event.parameters.map(nameOf);
      for (const userProperty of userProperties) {
        expect(names).not.toContain(userProperty);
      }
    }
  });

  it('item_id/item_name/quantity quedan opcionales en TODOS los eventos ecommerce que los usan (la guía: "uno de los dos es obligatorio" / "si no se envía, GA4 asume 1")', () => {
    const ecommerceEvents = KNOWLEDGE_SEED_EVENTS.filter((e) => e.protectionLevel === 'ecommerce');
    for (const event of ecommerceEvents) {
      for (const parameter of event.parameters) {
        if (['item_id', 'item_name', 'quantity'].includes(nameOf(parameter))) {
          expect(isOptional(parameter)).toBe(true);
        }
      }
    }
  });

  it('item_category/price NUNCA quedan opcionales en un evento ecommerce (son los que quedan protegidos)', () => {
    const ecommerceEvents = KNOWLEDGE_SEED_EVENTS.filter((e) => e.protectionLevel === 'ecommerce');
    for (const event of ecommerceEvents) {
      for (const parameter of event.parameters) {
        if (['item_category', 'price'].includes(nameOf(parameter))) {
          expect(isOptional(parameter)).toBe(false);
        }
      }
    }
  });
});

describe('Knowledge sin nota todavía', () => {
  it('crea exactamente 55 eventos y 32 parámetros', async () => {
    const { events, parameters } = await listKnowledge();
    expect(events).toHaveLength(55);
    expect(parameters).toHaveLength(32);
  });

  it('los 15 eventos ecommerce quedan con protectionLevel "ecommerce", los 13 estándar con "standard"', async () => {
    const { events } = await listKnowledge();
    expect(events.filter((e) => e.protectionLevel === 'ecommerce')).toHaveLength(15);
    expect(events.filter((e) => e.protectionLevel === 'standard')).toHaveLength(13);
    expect(events.filter((e) => e.protectionLevel === 'custom')).toHaveLength(27);
  });

  it('"purchase" (ecommerce) queda con sus parámetros asociados, item_id/item_name/quantity opcionales y el resto obligatorio', async () => {
    const { events } = await listKnowledge();
    const purchase = events.find((e) => e.name === 'purchase');
    expect(purchase?.protectionLevel).toBe('ecommerce');
    const paramNames = (purchase?.parameters ?? []).map((p) => p.name).sort();
    expect(paramNames).toEqual(
      ['currency', 'item_category', 'item_id', 'item_name', 'price', 'quantity', 'transaction_id', 'value'].sort()
    );
    const byName = new Map((purchase?.parameters ?? []).map((p) => [p.name, p]));
    expect(byName.get('item_id')?.isOptional).toBe(true);
    expect(byName.get('item_name')?.isOptional).toBe(true);
    expect(byName.get('quantity')?.isOptional).toBe(true);
    expect(byName.get('item_category')?.isOptional).toBe(false);
    expect(byName.get('price')?.isOptional).toBe(false);
    expect(byName.get('currency')?.isOptional).toBe(false);
    expect(byName.get('value')?.isOptional).toBe(false);
    expect(byName.get('transaction_id')?.isOptional).toBe(false);
  });

  it('"login" (standard) queda con sus parámetros asociados', async () => {
    const { events } = await listKnowledge();
    const login = events.find((e) => e.name === 'login');
    expect(login?.protectionLevel).toBe('standard');
    expect((login?.parameters ?? []).map((p) => p.name).sort()).toEqual(['method', 'section', 'status', 'sub_section'].sort());
  });

  it('item_category/price (obligatorios en purchase y otros eventos ecommerce) quedan protectedForEcommerce', async () => {
    const { parameters } = await listKnowledge();
    expect(parameters.find((p) => p.name === 'item_category')?.protectedForEcommerce).toBe(true);
    expect(parameters.find((p) => p.name === 'price')?.protectedForEcommerce).toBe(true);
    expect(parameters.find((p) => p.name === 'currency')?.protectedForEcommerce).toBe(true);
    expect(parameters.find((p) => p.name === 'transaction_id')?.protectedForEcommerce).toBe(true);
  });

  it('item_id/item_name/quantity (siempre opcionales en ecommerce) NO quedan protectedForEcommerce', async () => {
    const { parameters } = await listKnowledge();
    expect(parameters.find((p) => p.name === 'item_id')?.protectedForEcommerce).toBe(false);
    expect(parameters.find((p) => p.name === 'item_name')?.protectedForEcommerce).toBe(false);
    expect(parameters.find((p) => p.name === 'quantity')?.protectedForEcommerce).toBe(false);
  });

  it('user_id/login_status/customer_type existen como parámetros sueltos, sin asociar a ningún evento', async () => {
    const { events, parameters } = await listKnowledge();
    for (const name of ['user_id', 'login_status', 'customer_type']) {
      expect(parameters.some((p) => p.name === name)).toBe(true);
    }
    const associated = new Set(events.flatMap((e) => e.parameters.map((p) => p.name)));
    for (const name of ['user_id', 'login_status', 'customer_type']) {
      expect(associated.has(name)).toBe(false);
    }
  });
});
