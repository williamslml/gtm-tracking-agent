/**
 * Confirmación humana real de un contrato de evento cruzado — el modelo
 * solo lo propone en texto (ARCHITECTURE.md 12.2), este diálogo es la única
 * forma de que quede efectivamente registrado (POST /api/event-contracts).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithQueryClient } from '../test-utils';
import { EventContractDialog } from './event-contract-dialog';
import { api } from '../lib/api-client';
import type { GtmProperty, PendingItem } from '../lib/types';

vi.mock('../lib/api-client', () => ({ api: { get: vi.fn(), post: vi.fn(), put: vi.fn() } }));

function property(alias: string): GtmProperty {
  return {
    alias,
    accountId: 'a',
    containerId: 'c',
    credentialsRef: 'r',
    activeWorkspaceId: 'ws',
    qaEnvironmentId: null,
    organizationId: null,
    containerPublicId: null,
    baseUrl: null,
    description: null,
    taggingStyles: ['sdk'],
  };
}

function pendingItem(id: string, entityName: string): PendingItem {
  return {
    id,
    workspaceId: 'ws',
    entityType: 'tag',
    entityId: `entity-${id}`,
    entityName,
    requestedAt: new Date().toISOString(),
    qaStatus: 'approved',
    qaSpec: null,
    lastQaResult: null,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(api.get).mockImplementation(async (path: string) => {
    if (path === '/properties') return [property('sitio-web'), property('landing-promo')];
    if (path.startsWith('/properties/sitio-web/pending-items'))
      return [pendingItem('item-emisor', '[Agent] Custom HTML cta_recarga_push')];
    if (path.startsWith('/properties/landing-promo/pending-items'))
      return [pendingItem('item-receptor', '[Agent] Trigger recarga_click')];
    return [];
  });
});

describe('EventContractDialog', () => {
  // Timeout explícito (default 5000ms): 3 Select de Radix abrir/elegir en
  // secuencia + tipeo — bajo la suite completa corriendo en paralelo, la
  // contención de CPU empuja el tiempo real por encima de 5000ms aunque el
  // trabajo en sí tarda ~3.2s en aislamiento (verificado). No es un bug.
  it('confirma el contrato con el payload esperado', async () => {
    vi.mocked(api.post).mockResolvedValue({ id: 'contract-1' });
    const user = userEvent.setup();
    renderWithQueryClient(<EventContractDialog defaultProperty="sitio-web" />);

    await user.click(screen.getByRole('button', { name: 'Declarar contrato de evento' }));
    const dialog = await screen.findByRole('dialog');

    // Propiedad receptora: elegir "landing-promo".
    const receiverTrigger = within(dialog).getAllByRole('combobox')[1]!;
    await user.click(receiverTrigger);
    await user.click(await screen.findByRole('option', { name: 'landing-promo' }));

    // Item emisor.
    const emitterItemTrigger = within(dialog).getAllByRole('combobox')[2]!;
    await user.click(emitterItemTrigger);
    await user.click(await screen.findByRole('option', { name: '[Agent] Custom HTML cta_recarga_push' }));

    // Item receptor.
    const receiverItemTrigger = within(dialog).getAllByRole('combobox')[3]!;
    await user.click(receiverItemTrigger);
    await user.click(await screen.findByRole('option', { name: '[Agent] Trigger recarga_click' }));

    await user.type(within(dialog).getByLabelText('Nombre del evento'), 'recarga_click');
    // fireEvent.change en vez de user.type: userEvent interpreta `{`/`}` como
    // teclas especiales (ej. `{enter}`), no sirve para tipear JSON literal.
    fireEvent.change(within(dialog).getByLabelText('Parámetros (JSON)'), { target: { value: '{"monto": "number"}' } });

    await user.click(within(dialog).getByRole('button', { name: 'Confirmar contrato' }));

    await waitFor(() =>
      expect(api.post).toHaveBeenCalledWith('/event-contracts', {
        eventName: 'recarga_click',
        emitterProperty: 'sitio-web',
        emitterItemId: 'item-emisor',
        receiverProperty: 'landing-promo',
        receiverItemId: 'item-receptor',
        parametersSchema: { monto: 'number' },
        mechanism: 'dataLayer',
      })
    );
  }, 15000);

  /**
   * JSON.parse acepta primitivos válidos ("42", "null", "[1,2]") sin tirar
   * excepción — bug real encontrado en auditoría: sin este chequeo, el front
   * mandaba `parametersSchema: 42` tal cual al backend, que lo rechazaba con
   * un error de Zod poco legible en vez de un aviso claro acá mismo.
   */
  // Mismo motivo que arriba: 3 Select de Radix abrir/elegir en secuencia.
  it('rechaza parámetros que son JSON válido pero no un objeto (ej. un número o un array)', async () => {
    const user = userEvent.setup();
    renderWithQueryClient(<EventContractDialog defaultProperty="sitio-web" />);

    await user.click(screen.getByRole('button', { name: 'Declarar contrato de evento' }));
    const dialog = await screen.findByRole('dialog');

    const receiverTrigger = within(dialog).getAllByRole('combobox')[1]!;
    await user.click(receiverTrigger);
    await user.click(await screen.findByRole('option', { name: 'landing-promo' }));
    const emitterItemTrigger = within(dialog).getAllByRole('combobox')[2]!;
    await user.click(emitterItemTrigger);
    await user.click(await screen.findByRole('option', { name: '[Agent] Custom HTML cta_recarga_push' }));
    const receiverItemTrigger = within(dialog).getAllByRole('combobox')[3]!;
    await user.click(receiverItemTrigger);
    await user.click(await screen.findByRole('option', { name: '[Agent] Trigger recarga_click' }));
    await user.type(within(dialog).getByLabelText('Nombre del evento'), 'recarga_click');
    fireEvent.change(within(dialog).getByLabelText('Parámetros (JSON)'), { target: { value: '42' } });

    await user.click(within(dialog).getByRole('button', { name: 'Confirmar contrato' }));

    expect(api.post).not.toHaveBeenCalled();
  }, 15000);
});
