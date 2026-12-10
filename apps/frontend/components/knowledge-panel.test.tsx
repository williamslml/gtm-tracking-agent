/**
 * "Knowledge" — 2 tabs de nivel superior, Eventos y Parámetros
 * (ARCHITECTURE.md 12.6), reemplazando 2 listas apiladas (pedido explícito:
 * "para ver Parámetros tenía que bajar"). Un parámetro es un vocabulario
 * GLOBAL reutilizable entre eventos: se crea/edita/borra SOLO desde la tab
 * de Parámetros (pedido explícito: "al detalle del evento solo aparecen los
 * creados nada más, escoge, no se crea") — el popup de un evento únicamente
 * elige, con checkboxes, cuáles de los ya creados le corresponden. Edición
 * exclusiva desde acá, nunca una tool del chat — el gate real vive
 * server-side (`requireOrgAdmin`), esto prueba que la UI no ofrezca
 * agregar/editar/borrar a quien no es owner/admin de organización.
 *
 * Un solo FAB circular "Agregar" (pedido explícito, sin texto) abre el
 * diálogo de evento o de parámetro según cuál tab está activa (Eventos por
 * default). El buscador + los chips de tipo (exclusivos de Eventos) viven en
 * la misma fila que los triggers de las tabs.
 *
 * `protectionLevel`/`protectedForEcommerce` (sembrado por defecto,
 * ver gtm/knowledge-seed.ts en el backend): evento 'ecommerce' ni se edita
 * ni se borra (candado en vez de Pencil+Trash2); 'standard' se edita pero no
 * se borra (Pencil sí, Trash2 no); 'custom' libre. Un parámetro
 * `protectedForEcommerce: true` (obligatorio en ≥1 evento 'ecommerce') queda
 * de solo lectura COMPLETO: ni Pencil ni Trash2, candado en la fila, y su
 * diálogo abre sin ningún campo editable ni botón de guardar — nunca un
 * texto "Vista de solo lectura", el candado + la ausencia de controles ya lo
 * comunican.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithQueryClient } from '../test-utils';
import { KnowledgePanel } from './knowledge-panel';
import { api } from '../lib/api-client';
import { authClient } from '../lib/auth-client';
import { toast } from 'sonner';
import type { Knowledge } from '../hooks/use-knowledge';

vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock('../lib/api-client', () => ({ api: { get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn() } }));
vi.mock('../lib/auth-client', () => ({ authClient: { useActiveMemberRole: vi.fn() } }));

const EMPTY_KNOWLEDGE: Knowledge = { events: [], parameters: [] };

function mockRole(role: 'owner' | 'admin' | 'member' | null) {
  vi.mocked(authClient.useActiveMemberRole).mockReturnValue({ data: role ? { role } : null } as ReturnType<
    typeof authClient.useActiveMemberRole
  >);
}

function mockKnowledgeGet(knowledge: Knowledge) {
  vi.mocked(api.get).mockResolvedValue(knowledge);
}

/** La tab de Parámetros no está activa por default (Eventos sí) — hay que clickearla antes de interactuar con esa lista. */
async function switchToParametersTab(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole('tab', { name: /Parámetros/ }));
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('KnowledgePanel', () => {
  it('lista vacía: Eventos (tab activa por default) muestra el mensaje de "todavía no hay", y Parámetros también al cambiar de tab', async () => {
    mockRole('admin');
    mockKnowledgeGet(EMPTY_KNOWLEDGE);
    const user = userEvent.setup();
    renderWithQueryClient(<KnowledgePanel />);

    expect(await screen.findByText('Todavía no hay ningún evento cargado.')).toBeInTheDocument();

    await switchToParametersTab(user);
    expect(await screen.findByText('Todavía no hay ningún parámetro cargado.')).toBeInTheDocument();
  });

  it('sin rol owner/admin de organización, ambas tabs son de solo lectura (sin FAB ni Editar/Borrar)', async () => {
    mockRole('member');
    mockKnowledgeGet({
      events: [
        {
          id: 'ev-1',
          name: 'purchase',
          description: 'Al confirmar una compra',
          protectionLevel: 'custom',
          parameters: [{ id: 'param-1', name: 'value', description: 'Monto total', type: 'currency', protectedForEcommerce: false, isOptional: false }],
        },
      ],
      parameters: [{ id: 'param-1', name: 'value', description: 'Monto total', type: 'currency', protectedForEcommerce: false }],
    });
    const user = userEvent.setup();
    renderWithQueryClient(<KnowledgePanel />);

    await screen.findByText('purchase');
    expect(screen.queryByRole('button', { name: 'Agregar evento' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Editar purchase' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Eliminar purchase' })).not.toBeInTheDocument();

    await switchToParametersTab(user);
    expect(await screen.findByText('value')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Agregar parámetro' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Editar value' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Eliminar value' })).not.toBeInTheDocument();
  });

  describe('tabs', () => {
    it('Eventos es la tab activa por default; clickear "Parámetros" cambia la lista visible', async () => {
      mockRole('admin');
      mockKnowledgeGet({
        events: [{ id: 'ev-1', name: 'purchase', description: 'Al confirmar una compra', protectionLevel: 'custom', parameters: [] }],
        parameters: [{ id: 'param-1', name: 'value', description: 'Monto total', type: null, protectedForEcommerce: false }],
      });
      const user = userEvent.setup();
      renderWithQueryClient(<KnowledgePanel />);

      await screen.findByText('purchase');
      expect(screen.queryByText('value')).not.toBeInTheDocument();

      await switchToParametersTab(user);
      expect(await screen.findByText('value')).toBeInTheDocument();
      expect(screen.queryByText('purchase')).not.toBeInTheDocument();
    });
  });

  describe('Eventos', () => {
    it('un admin agrega un evento nuevo con el FAB — el formulario inicial no muestra el picker, y el dialog sigue abierto después (modo edición) para tildar parámetros ya creados', async () => {
      mockRole('admin');
      mockKnowledgeGet(EMPTY_KNOWLEDGE);
      vi.mocked(api.post).mockResolvedValue({
        id: 'ev-nuevo',
        name: 'purchase',
        description: 'Al confirmar una compra',
        protectionLevel: 'custom',
      });
      const user = userEvent.setup();
      renderWithQueryClient(<KnowledgePanel />);

      await screen.findByText('Todavía no hay ningún evento cargado.');
      await user.click(screen.getByRole('button', { name: 'Agregar evento' }));
      const dialog = await screen.findByRole('dialog');

      expect(within(dialog).queryByText('Parámetros')).not.toBeInTheDocument();

      await user.type(within(dialog).getByLabelText('Nombre'), 'purchase');
      await user.type(within(dialog).getByLabelText('Descripción'), 'Al confirmar una compra');
      await user.click(within(dialog).getByRole('button', { name: 'Agregar' }));

      await waitFor(() =>
        expect(api.post).toHaveBeenCalledWith('/organizations/active/knowledge/events', {
          name: 'purchase',
          description: 'Al confirmar una compra',
        })
      );
      expect(toast.success).toHaveBeenCalledWith('Se agregó el evento "purchase".');
      expect(within(dialog).getByText('Parámetros')).toBeInTheDocument();
      expect(within(dialog).getByRole('button', { name: 'Guardar cambios' })).toBeInTheDocument();
    });

    it('el FAB "Agregar evento" es circular, sin texto (solo el ícono +)', async () => {
      mockRole('admin');
      mockKnowledgeGet(EMPTY_KNOWLEDGE);
      renderWithQueryClient(<KnowledgePanel />);

      await screen.findByText('Todavía no hay ningún evento cargado.');
      const fab = screen.getByRole('button', { name: 'Agregar evento' });
      expect(fab).not.toHaveTextContent('Agregar');
    });

    it('borrar un evento pide confirmación antes de llamar al backend', async () => {
      mockRole('admin');
      mockKnowledgeGet({
        events: [
          { id: 'ev-1', name: 'purchase', description: 'Al confirmar una compra', protectionLevel: 'custom', parameters: [] },
        ],
        parameters: [],
      });
      vi.mocked(api.delete).mockResolvedValue(undefined);
      const user = userEvent.setup();
      renderWithQueryClient(<KnowledgePanel />);

      await screen.findByText('purchase');
      await user.click(screen.getByRole('button', { name: 'Eliminar purchase' }));

      expect(await screen.findByText('¿Eliminar "purchase"?')).toBeInTheDocument();
      expect(api.delete).not.toHaveBeenCalled();

      await user.click(screen.getByRole('button', { name: 'Eliminar' }));

      await waitFor(() => expect(api.delete).toHaveBeenCalledWith('/organizations/active/knowledge/events/ev-1'));
    });

    it('en el tope de eventos (55), el FAB "Agregar evento" queda deshabilitado', async () => {
      mockRole('admin');
      const events = Array.from({ length: 55 }, (_, i) => ({
        id: `ev-${i}`,
        name: `evento_${i}`,
        description: 'desc',
        protectionLevel: 'custom' as const,
        parameters: [],
      }));
      mockKnowledgeGet({ events, parameters: [] });
      renderWithQueryClient(<KnowledgePanel />);

      await screen.findByText('evento_0');
      expect(screen.getByRole('button', { name: 'Agregar evento' })).toBeDisabled();
    });

    it('al tipear un nombre de evento ya existente, avisa EN VIVO y deshabilita "Agregar" (case-insensitive)', async () => {
      mockRole('admin');
      mockKnowledgeGet({
        events: [
          { id: 'ev-1', name: 'purchase', description: 'Al confirmar una compra', protectionLevel: 'custom', parameters: [] },
        ],
        parameters: [],
      });
      const user = userEvent.setup();
      renderWithQueryClient(<KnowledgePanel />);

      await screen.findByText('purchase');
      await user.click(screen.getByRole('button', { name: 'Agregar evento' }));
      const dialog = await screen.findByRole('dialog');

      await user.type(within(dialog).getByLabelText('Nombre'), 'Purchase');
      await user.type(within(dialog).getByLabelText('Descripción'), 'otra descripción');

      expect(await within(dialog).findByText('Ya existe un evento llamado "Purchase".')).toBeInTheDocument();
      expect(within(dialog).getByRole('button', { name: 'Agregar' })).toBeDisabled();
      expect(api.post).not.toHaveBeenCalled();
    });

    it('editar un evento sin cambiar su nombre no se avisa a sí mismo como duplicado', async () => {
      mockRole('admin');
      mockKnowledgeGet({
        events: [
          { id: 'ev-1', name: 'purchase', description: 'Al confirmar una compra', protectionLevel: 'custom', parameters: [] },
        ],
        parameters: [],
      });
      const user = userEvent.setup();
      renderWithQueryClient(<KnowledgePanel />);

      await screen.findByText('purchase');
      await user.click(screen.getByRole('button', { name: 'Editar purchase' }));
      const dialog = await screen.findByRole('dialog');

      expect(within(dialog).queryByText(/Ya existe un evento llamado/)).not.toBeInTheDocument();
      expect(within(dialog).getByRole('button', { name: 'Guardar cambios' })).not.toBeDisabled();
    });

    describe('búsqueda y filtro por tipo', () => {
      function threeEvents(): Knowledge {
        return {
          events: [
            { id: 'ev-1', name: 'purchase', description: 'Al confirmar una compra', protectionLevel: 'ecommerce', parameters: [] },
            { id: 'ev-2', name: 'login', description: 'Al iniciar sesión', protectionLevel: 'standard', parameters: [] },
            { id: 'ev-3', name: 'menu_click', description: 'Click en el menú', protectionLevel: 'custom', parameters: [] },
          ],
          parameters: [],
        };
      }

      it('el buscador filtra la lista de eventos por nombre', async () => {
        mockRole('admin');
        mockKnowledgeGet(threeEvents());
        const user = userEvent.setup();
        renderWithQueryClient(<KnowledgePanel />);

        await screen.findByText('purchase');
        await user.type(screen.getByLabelText('Buscar evento por nombre'), 'log');

        expect(screen.getByText('login')).toBeInTheDocument();
        expect(screen.queryByText('purchase')).not.toBeInTheDocument();
        expect(screen.queryByText('menu_click')).not.toBeInTheDocument();
      });

      it('los chips de tipo filtran la lista de eventos, y son exclusivos de Eventos (no aparecen en Parámetros)', async () => {
        mockRole('admin');
        mockKnowledgeGet(threeEvents());
        const user = userEvent.setup();
        renderWithQueryClient(<KnowledgePanel />);

        await screen.findByText('purchase');
        await user.click(screen.getByRole('button', { name: /Ecommerce/ }));

        expect(screen.getByText('purchase')).toBeInTheDocument();
        expect(screen.queryByText('login')).not.toBeInTheDocument();
        expect(screen.queryByText('menu_click')).not.toBeInTheDocument();

        await switchToParametersTab(user);
        expect(screen.queryByRole('button', { name: /^Ecommerce/ })).not.toBeInTheDocument();
      });

      it('el buscador de Parámetros filtra de forma independiente al de Eventos', async () => {
        mockRole('admin');
        mockKnowledgeGet({
          events: [{ id: 'ev-1', name: 'purchase', description: 'Al confirmar una compra', protectionLevel: 'custom', parameters: [] }],
          parameters: [
            { id: 'param-1', name: 'value', description: 'Monto total', type: null, protectedForEcommerce: false },
            { id: 'param-2', name: 'currency', description: 'Moneda', type: null, protectedForEcommerce: false },
          ],
        });
        const user = userEvent.setup();
        renderWithQueryClient(<KnowledgePanel />);

        await switchToParametersTab(user);
        await screen.findByText('value');
        await user.type(screen.getByLabelText('Buscar parámetro por nombre'), 'curr');

        expect(screen.getByText('currency')).toBeInTheDocument();
        expect(screen.queryByText('value')).not.toBeInTheDocument();
      });
    });

    describe('protección por nivel (ecommerce/standard/custom, sembrado por defecto)', () => {
      it('evento "ecommerce": muestra un candado, sin botones de editar/borrar', async () => {
        mockRole('admin');
        mockKnowledgeGet({
          events: [
            { id: 'ev-1', name: 'purchase', description: 'Al confirmar una compra', protectionLevel: 'ecommerce', parameters: [] },
          ],
          parameters: [],
        });
        renderWithQueryClient(<KnowledgePanel />);

        await screen.findByText('purchase');
        expect(screen.queryByRole('button', { name: 'Editar purchase' })).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Eliminar purchase' })).not.toBeInTheDocument();
        expect(screen.getByLabelText('No se puede editar ni eliminar porque es un evento estándar de ecommerce.')).toBeInTheDocument();
      });

      it('evento "standard": se puede editar, pero no borrar', async () => {
        mockRole('admin');
        mockKnowledgeGet({
          events: [{ id: 'ev-1', name: 'login', description: 'Al iniciar sesión', protectionLevel: 'standard', parameters: [] }],
          parameters: [],
        });
        renderWithQueryClient(<KnowledgePanel />);

        await screen.findByText('login');
        expect(screen.getByRole('button', { name: 'Editar login' })).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Eliminar login' })).not.toBeInTheDocument();
      });

      it('evento "custom": editar y borrar como siempre', async () => {
        mockRole('admin');
        mockKnowledgeGet({
          events: [
            { id: 'ev-1', name: 'menu_click', description: 'Click en el menú', protectionLevel: 'custom', parameters: [] },
          ],
          parameters: [],
        });
        renderWithQueryClient(<KnowledgePanel />);

        await screen.findByText('menu_click');
        expect(screen.getByRole('button', { name: 'Editar menu_click' })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Eliminar menu_click' })).toBeInTheDocument();
      });

      it('ningún evento ni popup muestra badge de tipo (Personalizado/Estándar/Ecommerce) — se sacó, los chips de filtro alcanzan', async () => {
        mockRole('admin');
        mockKnowledgeGet({
          events: [
            { id: 'ev-1', name: 'purchase', description: 'Al confirmar una compra', protectionLevel: 'ecommerce', parameters: [] },
          ],
          parameters: [],
        });
        const user = userEvent.setup();
        renderWithQueryClient(<KnowledgePanel />);

        // "Ecommerce" solo debe existir como chip de filtro, nunca como badge junto al nombre de la fila.
        await screen.findByText('purchase');
        expect(screen.getByRole('button', { name: /Ecommerce/ })).toBeInTheDocument();

        // Clickear el nombre de la fila abre el detalle — tampoco ahí debe verse "Ecommerce" como badge.
        await user.click(screen.getByText('purchase'));
        const dialog = await screen.findByRole('dialog');
        expect(within(dialog).queryByText('Ecommerce')).not.toBeInTheDocument();
      });

      it('parámetro protegido (protectedForEcommerce: true): candado reemplaza Editar Y Borrar (no solo Borrar)', async () => {
        mockRole('admin');
        mockKnowledgeGet({
          events: [],
          parameters: [
            { id: 'param-1', name: 'item_category', description: 'Categoría del producto', type: 'text', protectedForEcommerce: true },
          ],
        });
        const user = userEvent.setup();
        renderWithQueryClient(<KnowledgePanel />);

        await switchToParametersTab(user);
        await screen.findByText('item_category');
        expect(screen.queryByRole('button', { name: 'Editar item_category' })).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Eliminar item_category' })).not.toBeInTheDocument();
        expect(
          screen.getByLabelText('No se puede editar ni eliminar porque es obligatorio para un evento estándar de ecommerce.')
        ).toBeInTheDocument();
      });

      it('clickear la fila de un parámetro protegido abre el diálogo completamente de solo lectura (nombre, tipo y descripción deshabilitados, sin botón de guardar, sin texto "Vista de solo lectura")', async () => {
        mockRole('admin');
        mockKnowledgeGet({
          events: [],
          parameters: [
            { id: 'param-1', name: 'item_category', description: 'Categoría del producto', type: 'text', protectedForEcommerce: true },
          ],
        });
        const user = userEvent.setup();
        renderWithQueryClient(<KnowledgePanel />);

        await switchToParametersTab(user);
        await user.click(await screen.findByText('item_category'));
        const dialog = await screen.findByRole('dialog');

        expect(within(dialog).getByLabelText('Nombre')).toBeDisabled();
        expect(within(dialog).getByLabelText('Descripción')).toBeDisabled();
        expect(within(dialog).getByLabelText('Tipo')).toBeDisabled();
        expect(within(dialog).queryByRole('button', { name: 'Guardar cambios' })).not.toBeInTheDocument();
        expect(within(dialog).queryByText(/Vista de solo lectura/)).not.toBeInTheDocument();
      });
    });

    describe('picker de parámetros — botón "Agregar" dentro del detalle abre una segunda vista de solo selección', () => {
      function knowledgeWithOneEvent(): Knowledge {
        return {
          events: [
            {
              id: 'ev-1',
              name: 'purchase',
              description: 'Al confirmar una compra',
              protectionLevel: 'custom',
              parameters: [{ id: 'param-1', name: 'value', description: 'Monto total', type: 'currency', protectedForEcommerce: false, isOptional: false }],
            },
          ],
          parameters: [
            { id: 'param-1', name: 'value', description: 'Monto total', type: 'currency', protectedForEcommerce: false },
            { id: 'param-2', name: 'currency', description: 'Código ISO de moneda', type: null, protectedForEcommerce: false },
          ],
        };
      }

      /** Abre el evento y el popup del picker, devuelve el popup del picker (el último dialog en el DOM). */
      async function openPicker(user: ReturnType<typeof userEvent.setup>) {
        await screen.findByText('purchase');
        await user.click(screen.getByRole('button', { name: 'Editar purchase' }));
        const eventDialog = await screen.findByRole('dialog');
        await user.click(within(eventDialog).getByRole('button', { name: 'Agregar' }));
        const dialogs = await screen.findAllByRole('dialog');
        return { eventDialog, pickerDialog: dialogs[dialogs.length - 1]! };
      }

      it('el detalle del evento muestra los parámetros ya asociados como badges y un botón "Agregar"', async () => {
        mockRole('admin');
        mockKnowledgeGet(knowledgeWithOneEvent());
        const user = userEvent.setup();
        renderWithQueryClient(<KnowledgePanel />);

        await screen.findByText('purchase');
        await user.click(screen.getByRole('button', { name: 'Editar purchase' }));
        const dialog = await screen.findByRole('dialog');

        expect(within(dialog).getByText('value')).toBeInTheDocument();
        expect(within(dialog).getByRole('button', { name: 'Agregar' })).toBeInTheDocument();
        expect(within(dialog).queryByRole('checkbox')).not.toBeInTheDocument();
      });

      it('el popup del picker lista TODOS los parámetros globales — tildado solo el ya asociado, con un checkbox "Opcional" por fila, sin botón de agregar/editar/borrar', async () => {
        mockRole('admin');
        mockKnowledgeGet(knowledgeWithOneEvent());
        const user = userEvent.setup();
        renderWithQueryClient(<KnowledgePanel />);

        const { pickerDialog } = await openPicker(user);

        expect(within(pickerDialog).getByRole('checkbox', { name: 'Asociar value a este evento' })).toBeChecked();
        expect(
          within(pickerDialog).getByRole('checkbox', { name: 'Asociar currency a este evento' })
        ).not.toBeChecked();
        expect(within(pickerDialog).getByRole('checkbox', { name: 'value es opcional para este evento' })).not.toBeChecked();
        expect(within(pickerDialog).getByRole('checkbox', { name: 'currency es opcional para este evento' })).toBeDisabled();
        expect(within(pickerDialog).queryByRole('button', { name: 'Agregar parámetro' })).not.toBeInTheDocument();
        expect(within(pickerDialog).queryByRole('button', { name: 'Editar value' })).not.toBeInTheDocument();
        expect(within(pickerDialog).queryByRole('button', { name: 'Eliminar value' })).not.toBeInTheDocument();
      });

      it('tildar un parámetro no asociado lo asocia al evento', async () => {
        mockRole('admin');
        mockKnowledgeGet(knowledgeWithOneEvent());
        vi.mocked(api.post).mockResolvedValue({ linked: true });
        const user = userEvent.setup();
        renderWithQueryClient(<KnowledgePanel />);

        const { pickerDialog } = await openPicker(user);

        await user.click(within(pickerDialog).getByRole('checkbox', { name: 'Asociar currency a este evento' }));

        await waitFor(() =>
          expect(api.post).toHaveBeenCalledWith('/organizations/active/knowledge/events/ev-1/parameters', {
            parameterId: 'param-2',
          })
        );
      });

      it('tildar "Opcional" en un parámetro ya asociado llama al PUT de opcionalidad', async () => {
        mockRole('admin');
        mockKnowledgeGet(knowledgeWithOneEvent());
        vi.mocked(api.put).mockResolvedValue({ isOptional: true });
        const user = userEvent.setup();
        renderWithQueryClient(<KnowledgePanel />);

        const { pickerDialog } = await openPicker(user);

        await user.click(within(pickerDialog).getByRole('checkbox', { name: 'value es opcional para este evento' }));

        await waitFor(() =>
          expect(api.put).toHaveBeenCalledWith('/organizations/active/knowledge/events/ev-1/parameters/param-1', {
            isOptional: true,
          })
        );
      });

      it('regresión: tras tildar, el checkbox queda marcado sin cerrar el dialog (antes quedaba "pegado" en destildado porque `editingEvent` no se releía de la query)', async () => {
        mockRole('admin');
        let linked = false;
        vi.mocked(api.get).mockImplementation(async () => ({
          events: [
            {
              id: 'ev-1',
              name: 'purchase',
              description: 'Al confirmar una compra',
              protectionLevel: 'custom',
              parameters: linked
                ? [{ id: 'param-2', name: 'currency', description: 'Código ISO de moneda', type: null, protectedForEcommerce: false, isOptional: false }]
                : [],
            },
          ],
          parameters: [
            { id: 'param-2', name: 'currency', description: 'Código ISO de moneda', type: null, protectedForEcommerce: false },
          ],
        }));
        vi.mocked(api.post).mockImplementation(async () => {
          linked = true;
          return { linked: true };
        });
        const user = userEvent.setup();
        renderWithQueryClient(<KnowledgePanel />);

        await screen.findByText('purchase');
        await user.click(screen.getByRole('button', { name: 'Editar purchase' }));
        const eventDialog = await screen.findByRole('dialog');
        await user.click(within(eventDialog).getByRole('button', { name: 'Agregar' }));

        const checkbox = await screen.findByRole('checkbox', { name: 'Asociar currency a este evento' });
        expect(checkbox).not.toBeChecked();

        await user.click(checkbox);

        await waitFor(() =>
          expect(screen.getByRole('checkbox', { name: 'Asociar currency a este evento' })).toBeChecked()
        );
      });

      it('destildar un parámetro asociado lo desasocia del evento', async () => {
        mockRole('admin');
        mockKnowledgeGet(knowledgeWithOneEvent());
        vi.mocked(api.delete).mockResolvedValue({ linked: false });
        const user = userEvent.setup();
        renderWithQueryClient(<KnowledgePanel />);

        const { pickerDialog } = await openPicker(user);

        await user.click(within(pickerDialog).getByRole('checkbox', { name: 'Asociar value a este evento' }));

        await waitFor(() =>
          expect(api.delete).toHaveBeenCalledWith('/organizations/active/knowledge/events/ev-1/parameters/param-1')
        );
      });

      it('sin parámetros cargados en la organización, el popup del picker avisa que se crean desde la lista de Parámetros', async () => {
        mockRole('admin');
        mockKnowledgeGet({
          events: [
            { id: 'ev-1', name: 'purchase', description: 'Al confirmar una compra', protectionLevel: 'custom', parameters: [] },
          ],
          parameters: [],
        });
        const user = userEvent.setup();
        renderWithQueryClient(<KnowledgePanel />);

        const { pickerDialog } = await openPicker(user);

        expect(within(pickerDialog).getByText(/Se crean desde la lista de Parámetros/)).toBeInTheDocument();
      });
    });
  });

  describe('descripción — auto-resize + contador de 50 caracteres', () => {
    it('el contador de la descripción del evento refleja la longitud y no deja tipear más de 50', async () => {
      mockRole('admin');
      mockKnowledgeGet(EMPTY_KNOWLEDGE);
      const user = userEvent.setup();
      renderWithQueryClient(<KnowledgePanel />);

      await screen.findByText('Todavía no hay ningún evento cargado.');
      await user.click(screen.getByRole('button', { name: 'Agregar evento' }));
      const dialog = await screen.findByRole('dialog');
      const description = within(dialog).getByLabelText('Descripción');

      expect(description).toHaveAttribute('maxlength', '50');
      await user.type(description, 'hola');
      expect(within(dialog).getByText('4/50')).toBeInTheDocument();
    });

    it('el contador de la descripción del parámetro refleja la longitud y no deja tipear más de 50', async () => {
      mockRole('admin');
      mockKnowledgeGet(EMPTY_KNOWLEDGE);
      const user = userEvent.setup();
      renderWithQueryClient(<KnowledgePanel />);

      await switchToParametersTab(user);
      await screen.findByText('Todavía no hay ningún parámetro cargado.');
      await user.click(screen.getByRole('button', { name: 'Agregar parámetro' }));
      const dialog = await screen.findByRole('dialog');
      const description = within(dialog).getByLabelText('Descripción');

      expect(description).toHaveAttribute('maxlength', '50');
      await user.type(description, 'moneda');
      expect(within(dialog).getByText('6/50')).toBeInTheDocument();
    });
  });

  describe('Parámetros', () => {
    it('un admin agrega un parámetro nuevo con el FAB (tab Parámetros activa)', async () => {
      mockRole('admin');
      mockKnowledgeGet(EMPTY_KNOWLEDGE);
      vi.mocked(api.post).mockResolvedValue({
        id: 'param-nuevo',
        name: 'value',
        description: 'Monto total',
        type: 'currency',
        protectedForEcommerce: false,
      });
      const user = userEvent.setup();
      renderWithQueryClient(<KnowledgePanel />);

      await switchToParametersTab(user);
      await screen.findByText('Todavía no hay ningún parámetro cargado.');
      await user.click(screen.getByRole('button', { name: 'Agregar parámetro' }));
      const dialog = await screen.findByRole('dialog');

      await user.type(within(dialog).getByLabelText('Nombre'), 'value');
      await user.type(within(dialog).getByLabelText('Descripción'), 'Monto total');
      await user.click(within(dialog).getByLabelText('Tipo'));
      await user.click(await screen.findByRole('option', { name: 'Moneda' }));
      await user.click(within(dialog).getByRole('button', { name: 'Agregar' }));

      await waitFor(() =>
        expect(api.post).toHaveBeenCalledWith('/organizations/active/knowledge/parameters', {
          name: 'value',
          description: 'Monto total',
          type: 'currency',
        })
      );
      expect(toast.success).toHaveBeenCalledWith('Se agregó el parámetro "value".');
    });

    it('un admin edita un parámetro existente — el dialog llega precargado', async () => {
      mockRole('owner');
      mockKnowledgeGet({
        events: [],
        parameters: [{ id: 'param-1', name: 'value', description: 'Monto total', type: null, protectedForEcommerce: false }],
      });
      vi.mocked(api.put).mockResolvedValue({
        id: 'param-1',
        name: 'value',
        description: 'Monto total en USD',
        type: null,
        protectedForEcommerce: false,
      });
      const user = userEvent.setup();
      renderWithQueryClient(<KnowledgePanel />);

      await switchToParametersTab(user);
      await screen.findByText('value');
      await user.click(screen.getByRole('button', { name: 'Editar value' }));
      const dialog = await screen.findByRole('dialog');

      expect(within(dialog).getByLabelText('Nombre')).toHaveValue('value');
      expect(within(dialog).getByLabelText('Descripción')).toHaveValue('Monto total');

      await user.clear(within(dialog).getByLabelText('Descripción'));
      await user.type(within(dialog).getByLabelText('Descripción'), 'Monto total en USD');
      await user.click(within(dialog).getByRole('button', { name: 'Guardar cambios' }));

      await waitFor(() =>
        expect(api.put).toHaveBeenCalledWith('/organizations/active/knowledge/parameters/param-1', {
          name: 'value',
          description: 'Monto total en USD',
          type: null,
        })
      );
    });

    it('la fila de la lista muestra solo nombre + descripción (sin badge de tipo)', async () => {
      mockRole('member');
      mockKnowledgeGet({
        events: [],
        parameters: [{ id: 'param-1', name: 'value', description: 'Monto total', type: 'currency', protectedForEcommerce: false }],
      });
      const user = userEvent.setup();
      renderWithQueryClient(<KnowledgePanel />);

      await switchToParametersTab(user);
      await screen.findByText('value');
      expect(screen.getByText('Monto total')).toBeInTheDocument();
      expect(screen.queryByText('Moneda')).not.toBeInTheDocument();
    });

    it('borrar un parámetro pide confirmación antes de llamar al backend', async () => {
      mockRole('admin');
      mockKnowledgeGet({
        events: [],
        parameters: [{ id: 'param-1', name: 'value', description: 'Monto total', type: null, protectedForEcommerce: false }],
      });
      vi.mocked(api.delete).mockResolvedValue(undefined);
      const user = userEvent.setup();
      renderWithQueryClient(<KnowledgePanel />);

      await switchToParametersTab(user);
      await screen.findByText('value');
      await user.click(screen.getByRole('button', { name: 'Eliminar value' }));

      expect(await screen.findByText('¿Eliminar "value"?')).toBeInTheDocument();
      expect(api.delete).not.toHaveBeenCalled();

      await user.click(screen.getByRole('button', { name: 'Eliminar' }));

      await waitFor(() =>
        expect(api.delete).toHaveBeenCalledWith('/organizations/active/knowledge/parameters/param-1')
      );
    });

    it('en el tope de parámetros (32), el FAB "Agregar parámetro" queda deshabilitado', async () => {
      mockRole('admin');
      const parameters = Array.from({ length: 32 }, (_, i) => ({
        id: `param-${i}`,
        name: `param_${i}`,
        description: 'relleno',
        type: null,
        protectedForEcommerce: false,
      }));
      mockKnowledgeGet({ events: [], parameters });
      const user = userEvent.setup();
      renderWithQueryClient(<KnowledgePanel />);

      await switchToParametersTab(user);
      await screen.findByText('param_0');
      expect(screen.getByRole('button', { name: 'Agregar parámetro' })).toBeDisabled();
    });

    it('al tipear un nombre de parámetro ya existente, avisa EN VIVO y deshabilita "Agregar" (case-insensitive)', async () => {
      mockRole('admin');
      mockKnowledgeGet({
        events: [],
        parameters: [{ id: 'param-1', name: 'value', description: 'Monto total', type: null, protectedForEcommerce: false }],
      });
      const user = userEvent.setup();
      renderWithQueryClient(<KnowledgePanel />);

      await switchToParametersTab(user);
      await screen.findByText('value');
      await user.click(screen.getByRole('button', { name: 'Agregar parámetro' }));
      const dialog = await screen.findByRole('dialog');

      await user.type(within(dialog).getByLabelText('Nombre'), 'Value');
      await user.type(within(dialog).getByLabelText('Descripción'), 'otra descripción');

      expect(await within(dialog).findByText('Ya existe un parámetro llamado "Value".')).toBeInTheDocument();
      expect(within(dialog).getByRole('button', { name: 'Agregar' })).toBeDisabled();
      expect(api.post).not.toHaveBeenCalled();
    });
  });

  describe('filas accesibles', () => {
    const KNOWLEDGE: Knowledge = {
      events: [
        {
          id: 'ev-1',
          name: 'purchase',
          description: 'Al confirmar una compra',
          protectionLevel: 'custom',
          parameters: [{ id: 'param-1', name: 'value', description: 'Monto total', type: 'currency', protectedForEcommerce: false, isOptional: false }],
        },
      ],
      parameters: [{ id: 'param-1', name: 'value', description: 'Monto total', type: 'currency', protectedForEcommerce: false }],
    };

    it('la fila no es un botón que contiene botones: abrir es el botón del nombre, y Editar y Eliminar quedan como botones propios', async () => {
      mockRole('admin');
      mockKnowledgeGet(KNOWLEDGE);
      renderWithQueryClient(<KnowledgePanel />);

      const row = (await screen.findAllByTestId('knowledge-row'))[0];
      expect(row).not.toHaveAttribute('role');
      expect(row).not.toHaveAttribute('tabindex');
      for (const button of within(row).getAllByRole('button')) {
        expect(button.querySelector('button')).toBeNull();
      }
      expect(within(row).getByRole('button', { name: 'purchase' })).toBeInTheDocument();
      expect(within(row).getByRole('button', { name: 'Editar purchase' })).toBeInTheDocument();
    });

    it('con teclado, Enter sobre el nombre abre el detalle del evento', async () => {
      mockRole('member');
      mockKnowledgeGet(KNOWLEDGE);
      const user = userEvent.setup();
      renderWithQueryClient(<KnowledgePanel />);

      (await screen.findByRole('button', { name: 'purchase' })).focus();
      await user.keyboard('{Enter}');
      expect(await screen.findByRole('dialog')).toBeInTheDocument();
    });

    it('el clic en el resto de la fila es un atajo que abre el detalle del parámetro', async () => {
      mockRole('member');
      mockKnowledgeGet(KNOWLEDGE);
      const user = userEvent.setup();
      renderWithQueryClient(<KnowledgePanel />);

      await switchToParametersTab(user);
      await user.click(await screen.findByText('Monto total'));
      expect(await screen.findByRole('dialog')).toBeInTheDocument();
    });
  });
});
