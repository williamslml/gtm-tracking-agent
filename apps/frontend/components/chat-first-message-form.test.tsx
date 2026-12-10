/**
 * Formulario guiado del primer mensaje del chat (ver lib/chat-first-message.ts
 * para el contexto de diseño completo). Estos tests prueban el componente en
 * aislamiento — el wiring con ChatPanel (cuándo se muestra/descarta/recupera)
 * tiene sus propios tests en chat-panel.test.tsx.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithQueryClient } from '../test-utils';
import { ChatFirstMessageForm } from './chat-first-message-form';
import { useKnowledge, type Knowledge } from '../hooks/use-knowledge';
import type { GtmProperty } from '../lib/types';

vi.mock('../hooks/use-knowledge', async () => {
  const actual = await vi.importActual<typeof import('../hooks/use-knowledge')>('../hooks/use-knowledge');
  return { ...actual, useKnowledge: vi.fn() };
});

const PROPERTY: GtmProperty = {
  alias: 'sitio-web',
  accountId: 'a',
  containerId: 'c',
  credentialsRef: 'r',
  activeWorkspaceId: null,
  qaEnvironmentId: null,
  organizationId: 'org-1',
  containerPublicId: null,
  baseUrl: 'https://ejemplo.com',
  description: null,
  taggingStyles: ['sdk'],
};

const EMPTY_KNOWLEDGE: Knowledge = { events: [], parameters: [] };

const KNOWLEDGE_WITH_EVENTS: Knowledge = {
  parameters: [
    { id: 'p-currency', name: 'currency', description: 'Moneda', type: 'currency', protectedForEcommerce: true },
    { id: 'p-coupon', name: 'coupon', description: 'Cupón aplicado', type: 'text', protectedForEcommerce: false },
  ],
  events: [
    {
      id: 'ev-purchase',
      name: 'purchase',
      description: 'Compra confirmada',
      protectionLevel: 'ecommerce',
      parameters: [
        { id: 'p-currency', name: 'currency', description: 'Moneda', type: 'currency', isOptional: false, protectedForEcommerce: true },
        { id: 'p-coupon', name: 'coupon', description: 'Cupón aplicado', type: 'text', isOptional: true, protectedForEcommerce: false },
      ],
    },
    {
      id: 'ev-generate-lead',
      name: 'generate_lead',
      description: 'Formulario de contacto enviado',
      protectionLevel: 'standard',
      parameters: [],
    },
  ],
};

function mockKnowledge(data: Knowledge) {
  vi.mocked(useKnowledge).mockReturnValue({ data } as unknown as ReturnType<typeof useKnowledge>);
}

/** El dialog de "Datos a capturar" arranca cerrado — hay que abrirlo antes de interactuar con su buscador/checklist. */
async function openParametersDialog(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByLabelText('Datos a capturar'));
}

function renderForm(
  overrides: { activeProperty?: GtmProperty | undefined; onSubmit?: (text: string) => void } & {
    noActiveProperty?: boolean;
  } = {}
) {
  const onSubmit = overrides.onSubmit ?? vi.fn();
  const activeProperty = overrides.noActiveProperty ? undefined : (overrides.activeProperty ?? PROPERTY);
  const { unmount } = renderWithQueryClient(
    <ChatFirstMessageForm activeProperty={activeProperty} platformAlias={activeProperty?.alias ?? null} onSubmit={onSubmit} />
  );
  return { onSubmit, unmount };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockKnowledge(EMPTY_KNOWLEDGE);
  // El formulario ahora persiste un borrador real en sessionStorage (ver
  // lib/chat-first-message-draft.ts) — sin esto, lo que un test escribe en
  // el formulario queda guardado y se restaura solo en el siguiente test.
  sessionStorage.clear();
});

describe('ChatFirstMessageForm', () => {
  it('sin eventos de Knowledge, no muestra el desplegable de evento', () => {
    renderForm();
    expect(screen.queryByLabelText('Evento')).not.toBeInTheDocument();
  });

  it('con eventos de Knowledge, el dialog los lista con su descripción, en el orden que vienen de Knowledge, y sin nada seleccionado por defecto', async () => {
    mockKnowledge(KNOWLEDGE_WITH_EVENTS);
    const user = userEvent.setup();
    renderForm();

    expect(screen.getByText('Elige un evento de la lista')).toBeInTheDocument();

    await user.click(screen.getByLabelText('Evento'));
    const purchaseOption = screen.getByRole('checkbox', { name: 'purchase' });
    const leadOption = screen.getByRole('checkbox', { name: 'generate_lead' });

    expect(purchaseOption.compareDocumentPosition(leadOption) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    // La descripción de Knowledge se muestra junto al nombre.
    expect(screen.getByText('Compra confirmada')).toBeInTheDocument();
    expect(screen.getByText('Formulario de contacto enviado')).toBeInTheDocument();
  });

  it('la página viene precargada con el baseUrl de la propiedad activa (el prefijo https:// no se repite en el valor editable)', () => {
    renderForm();
    expect(screen.getByLabelText('Página')).toHaveValue('ejemplo.com/');
  });

  it('el submit queda deshabilitado sin descripción, sin página o sin tipo de interacción', async () => {
    const user = userEvent.setup();
    renderForm();

    const submit = screen.getByRole('button', { name: 'Enviar' });
    expect(submit).toBeDisabled();

    await user.type(screen.getByLabelText('Trigger'), 'El botón Comprar');
    // La página ya viene precargada con el baseUrl, pero falta elegir el tipo de interacción.
    expect(submit).toBeDisabled();

    await user.click(screen.getByLabelText('Interacción'));
    await user.click(screen.getByRole('checkbox', { name: 'Un clic' }));
    expect(submit).not.toBeDisabled();

    // Vaciar la página (precargada, pero editable) vuelve a bloquear el submit.
    await user.clear(screen.getByLabelText('Página'));
    expect(submit).toBeDisabled();

    await user.type(screen.getByLabelText('Página'), 'ejemplo.com/checkout');
    expect(submit).not.toBeDisabled();
  });

  it('el prefijo "https://" es fijo: si lo tipean (en cualquier posición) se borra solo del campo editable', async () => {
    const user = userEvent.setup();
    renderForm();

    await user.clear(screen.getByLabelText('Página'));
    await user.type(screen.getByLabelText('Página'), 'https://ejemplo.com/');

    expect(screen.getByLabelText('Página')).toHaveValue('ejemplo.com/');
  });

  it('"Agregar" suma un campo nuevo, y ambos se envían cuando son válidos', async () => {
    const user = userEvent.setup();
    const { onSubmit } = renderForm();

    await user.type(screen.getByLabelText('Trigger'), 'El botón Comprar');
    await user.click(screen.getByLabelText('Interacción'));
    await user.click(screen.getByRole('checkbox', { name: 'No estoy seguro' }));
    await user.click(screen.getByRole('button', { name: 'Agregar' }));
    await user.type(screen.getByLabelText('Página adicional 2'), 'ejemplo.com/checkout');
    await user.click(screen.getByRole('button', { name: 'Enviar' }));

    expect(onSubmit).toHaveBeenCalledWith(
      'El botón Comprar. Está en https://ejemplo.com/ y en https://ejemplo.com/checkout.',
      undefined
    );
  });

  it('el tipo de interacción arranca sin nada elegido, y el dialog lista las 5 opciones', async () => {
    const user = userEvent.setup();
    renderForm();

    expect(await screen.findByText('Elige el tipo de interacción')).toBeInTheDocument();

    await user.click(screen.getByLabelText('Interacción'));
    for (const option of ['Un clic', 'Se envía un formulario', 'Aparece en pantalla', 'Se carga la página', 'No estoy seguro']) {
      expect(screen.getByRole('checkbox', { name: option })).toBeInTheDocument();
    }
  });

  it('elegir un tipo de interacción lo refleja en el trigger y cierra el dialog', async () => {
    const user = userEvent.setup();
    renderForm();

    await user.click(screen.getByLabelText('Interacción'));
    await user.click(screen.getByRole('checkbox', { name: 'Un clic' }));

    expect(screen.getByText('Un clic')).toBeInTheDocument();
    expect(screen.queryByRole('checkbox', { name: 'Se envía un formulario' })).not.toBeInTheDocument();
  });

  it('onSubmit incluye el tipo de interacción elegido, pero NO cuando es "No estoy seguro"', async () => {
    const user = userEvent.setup();
    const { onSubmit } = renderForm();

    await user.type(screen.getByLabelText('Trigger'), 'El botón Comprar');
    await user.click(screen.getByLabelText('Interacción'));
    await user.click(screen.getByRole('checkbox', { name: 'Un clic' }));
    await user.click(screen.getByRole('button', { name: 'Enviar' }));

    expect(onSubmit).toHaveBeenCalledWith(
      'El botón Comprar. Está en https://ejemplo.com/.',
      undefined
    );

    vi.mocked(onSubmit).mockClear();
    await user.click(screen.getByLabelText('Interacción'));
    await user.click(screen.getByRole('checkbox', { name: 'No estoy seguro' }));
    await user.click(screen.getByRole('button', { name: 'Enviar' }));

    // Sin interacción declarada no hay oración activa: manda la frase del usuario.
    expect(onSubmit).toHaveBeenCalledWith('El botón Comprar. Está en https://ejemplo.com/.', undefined);
  });

  it('un chip de ejemplo precarga el textarea con la plantilla editable', async () => {
    const user = userEvent.setup();
    renderForm();

    await user.click(screen.getByRole('button', { name: 'Botón' }));

    expect(screen.getByLabelText('Trigger')).toHaveValue('El botón [nombre] cuando le hacen clic');
  });

  it('chip + interacción: el mensaje sale con la oración activa y el nombre real del elemento', async () => {
    const user = userEvent.setup();
    const { onSubmit } = renderForm();

    // El chip registra el TIPO de elemento (elementKind) — es lo que habilita
    // la oración activa. El texto final se escribe completo (el reemplazo del
    // [nombre] seleccionado depende del rAF y ya está cubierto por el test de
    // arriba).
    await user.click(screen.getByRole('button', { name: 'Botón' }));
    await user.clear(screen.getByLabelText('Trigger'));
    await user.type(screen.getByLabelText('Trigger'), 'El botón Tomar el examen cuando le hacen clic');
    // El campo Página viene precargado con el baseUrl de la propiedad activa:
    // se limpia para no concatenar dos URLs.
    await user.clear(screen.getByLabelText('Página'));
    await user.type(screen.getByLabelText('Página'), 'ejemplo.com/');
    await user.click(screen.getByLabelText('Interacción'));
    await user.click(screen.getByRole('checkbox', { name: 'Un clic' }));
    await user.click(screen.getByRole('button', { name: 'Enviar' }));

    expect(onSubmit).toHaveBeenCalledWith(
      'El usuario hace clic en el botón "Tomar el examen". Está en https://ejemplo.com/.',
      undefined
    );
  });

  it('evento existente: el dialog muestra el checklist de sus parámetros, obligatorios tildados y bloqueados', async () => {
    mockKnowledge(KNOWLEDGE_WITH_EVENTS);
    const user = userEvent.setup();
    renderForm();

    await user.click(screen.getByLabelText('Evento'));
    await user.click(screen.getByRole('checkbox', { name: 'purchase' }));
    await openParametersDialog(user);

    const currencyCheckbox = screen.getByRole('checkbox', { name: 'Capturar currency' });
    expect(currencyCheckbox).toBeChecked();
    expect(currencyCheckbox).toBeDisabled();

    const couponCheckbox = screen.getByRole('checkbox', { name: 'Capturar coupon' });
    expect(couponCheckbox).not.toBeChecked();
    expect(couponCheckbox).not.toBeDisabled();
  });

  it('sin evento seleccionado, el dialog muestra TODOS los parámetros de Knowledge, ninguno bloqueado', async () => {
    mockKnowledge(KNOWLEDGE_WITH_EVENTS);
    const user = userEvent.setup();
    renderForm();
    await openParametersDialog(user);

    const currencyCheckbox = screen.getByRole('checkbox', { name: 'Capturar currency' });
    const couponCheckbox = screen.getByRole('checkbox', { name: 'Capturar coupon' });
    expect(currencyCheckbox).not.toBeChecked();
    expect(currencyCheckbox).not.toBeDisabled();
    expect(couponCheckbox).not.toBeChecked();
    expect(couponCheckbox).not.toBeDisabled();
  });

  it('el buscador del dialog filtra los parámetros por nombre', async () => {
    mockKnowledge(KNOWLEDGE_WITH_EVENTS);
    const user = userEvent.setup();
    renderForm();
    await openParametersDialog(user);

    await user.type(screen.getByLabelText('Buscar dato a capturar'), 'coup');

    expect(screen.getByRole('checkbox', { name: 'Capturar coupon' })).toBeInTheDocument();
    expect(screen.queryByRole('checkbox', { name: 'Capturar currency' })).not.toBeInTheDocument();
  });

  it('el trigger del dialog resume cuántos datos hay tildados', async () => {
    mockKnowledge(KNOWLEDGE_WITH_EVENTS);
    const user = userEvent.setup();
    renderForm();
    await openParametersDialog(user);

    await user.click(screen.getByRole('checkbox', { name: 'Capturar coupon' }));

    expect(screen.getByText('1 dato seleccionado')).toBeInTheDocument();
  });

  it('sin ningún parámetro en Knowledge, avisa en vez de mostrar un dialog vacío', () => {
    renderForm();
    // El texto visible no dice "Knowledge" (vocabulario interno): ver auditoría
    // 2026-09-19.
    expect(screen.getByText('Todavía no hay parámetros definidos.')).toBeInTheDocument();
    expect(screen.queryByLabelText('Datos a capturar')).not.toBeInTheDocument();
  });

  it('onSubmit recibe el mensaje compuesto con evento existente + parámetros tildados', async () => {
    mockKnowledge(KNOWLEDGE_WITH_EVENTS);
    const user = userEvent.setup();
    const { onSubmit } = renderForm();

    await user.click(screen.getByLabelText('Evento'));
    await user.click(screen.getByRole('checkbox', { name: 'purchase' }));
    await openParametersDialog(user);
    await user.click(screen.getByRole('checkbox', { name: 'Capturar coupon' }));
    await user.click(screen.getByRole('button', { name: 'Listo' }));
    await user.type(screen.getByLabelText('Trigger'), 'El botón Comprar cuando le hacen clic');
    await user.click(screen.getByLabelText('Interacción'));
    await user.click(screen.getByRole('checkbox', { name: 'No estoy seguro' }));
    await user.click(screen.getByRole('button', { name: 'Enviar' }));

    expect(onSubmit).toHaveBeenCalledWith(
      'El botón Comprar cuando le hacen clic. Está en https://ejemplo.com/. Se registra con el evento existente "purchase" y envía currency y coupon.',
      { selectedEventId: 'ev-purchase' }
    );
  });

  it('Ubicación o referencia es opcional (no bloquea el submit) y se incluye en el mensaje cuando se llena', async () => {
    const user = userEvent.setup();
    const { onSubmit } = renderForm();

    await user.type(screen.getByLabelText('Trigger'), 'El botón Comprar');
    await user.click(screen.getByLabelText('Interacción'));
    await user.click(screen.getByRole('checkbox', { name: 'No estoy seguro' }));
    expect(screen.getByRole('button', { name: 'Enviar' })).not.toBeDisabled();

    await user.type(screen.getByLabelText('Ubicación o referencia'), 'en el hero');
    await user.click(screen.getByRole('button', { name: 'Enviar' }));

    expect(onSubmit).toHaveBeenCalledWith(
      'El botón Comprar. Está en el hero, en https://ejemplo.com/.',
      undefined
    );
  });

  it('un parámetro tildado muestra un input de "valor fijo" opcional, y su valor viaja en el mensaje compuesto', async () => {
    mockKnowledge(KNOWLEDGE_WITH_EVENTS);
    const user = userEvent.setup();
    const { onSubmit } = renderForm();

    await user.click(screen.getByLabelText('Evento'));
    await user.click(screen.getByRole('checkbox', { name: 'purchase' }));
    await openParametersDialog(user);

    // El input de valor fijo solo aparece para el parámetro tildado (currency, obligatorio y tildado por defecto).
    expect(screen.getByLabelText('Valor fijo de currency')).toBeInTheDocument();
    expect(screen.queryByLabelText('Valor fijo de coupon')).not.toBeInTheDocument();

    await user.type(screen.getByLabelText('Valor fijo de currency'), 'USD');
    await user.click(screen.getByRole('button', { name: 'Listo' }));
    await user.type(screen.getByLabelText('Trigger'), 'El botón Comprar cuando le hacen clic');
    await user.click(screen.getByLabelText('Interacción'));
    await user.click(screen.getByRole('checkbox', { name: 'No estoy seguro' }));
    await user.click(screen.getByRole('button', { name: 'Enviar' }));

    expect(onSubmit).toHaveBeenCalledWith(
      'El botón Comprar cuando le hacen clic. Está en https://ejemplo.com/. Se registra con el evento existente "purchase" y envía currency con el valor fijo "USD".',
      { selectedEventId: 'ev-purchase' }
    );
  });

  it('destildar un parámetro oculta y descarta su valor fijo', async () => {
    mockKnowledge(KNOWLEDGE_WITH_EVENTS);
    const user = userEvent.setup();
    renderForm();

    await user.click(screen.getByLabelText('Evento'));
    await user.click(screen.getByRole('checkbox', { name: 'purchase' }));
    await openParametersDialog(user);

    await user.type(screen.getByLabelText('Valor fijo de currency'), 'USD');
    await user.click(screen.getByRole('checkbox', { name: 'Capturar coupon' }));
    await user.type(screen.getByLabelText('Valor fijo de coupon'), 'BIENVENIDA10');
    await user.click(screen.getByRole('checkbox', { name: 'Capturar coupon' }));

    expect(screen.queryByLabelText('Valor fijo de coupon')).not.toBeInTheDocument();
  });

  it('el formulario es obligatorio: muestra la frase guía y no tiene salida al chat libre', () => {
    renderForm();

    expect(screen.getByText('Cuanto más detalle des, mejor será el seguimiento.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Prefiero escribir directamente' })).not.toBeInTheDocument();
    // El único camino es enviarlo.
    expect(screen.getByRole('button', { name: 'Enviar' })).toBeInTheDocument();
  });

  describe('borrador en sessionStorage (pedido explícito: no perder lo escrito sin enviar)', () => {
    it('completar campos sin enviar los guarda en sessionStorage', async () => {
      const user = userEvent.setup();
      renderForm();

      await user.type(screen.getByLabelText('Trigger'), 'El botón Comprar');
      await user.type(screen.getByLabelText('Ubicación o referencia'), 'en el hero');

      const raw = sessionStorage.getItem('chat-first-message-draft');
      expect(raw).not.toBeNull();
      const saved = JSON.parse(raw!);
      expect(saved.description).toBe('El botón Comprar');
      expect(saved.locationReference).toBe('en el hero');
    });

    it('desmontar (navegar afuera) y volver a montar restaura exactamente lo que había, sin haber enviado', async () => {
      const user = userEvent.setup();
      const { unmount } = renderForm();

      await user.type(screen.getByLabelText('Trigger'), 'El botón Comprar');
      await user.clear(screen.getByLabelText('Página'));
      await user.type(screen.getByLabelText('Página'), 'ejemplo.com/checkout');
      await user.click(screen.getByLabelText('Interacción'));
      await user.click(screen.getByRole('checkbox', { name: 'Un clic' }));
      unmount();

      renderForm();

      expect(await screen.findByLabelText('Trigger')).toHaveValue('El botón Comprar');
      expect(screen.getByLabelText('Página')).toHaveValue('ejemplo.com/checkout');
      expect(screen.getByText('Un clic')).toBeInTheDocument();
    });

    it('enviar el formulario borra el borrador — la próxima conversación nueva arranca en blanco', async () => {
      const user = userEvent.setup();
      const { unmount } = renderForm();

      await user.type(screen.getByLabelText('Trigger'), 'El botón Comprar');
      await user.click(screen.getByLabelText('Interacción'));
      await user.click(screen.getByRole('checkbox', { name: 'No estoy seguro' }));
      await user.click(screen.getByRole('button', { name: 'Enviar' }));

      expect(sessionStorage.getItem('chat-first-message-draft')).toBeNull();
      unmount();

      renderForm();
      expect(await screen.findByLabelText('Trigger')).toHaveValue('');
    });

    it('un borrador vacío (nada escrito, sin baseUrl que precargue la página) no deja nada guardado', async () => {
      // Con propiedad activa (PROPERTY.baseUrl), el campo Página arranca
      // precargado — eso ya cuenta como "contenido" real (es la URL a la que
      // se va a ir), así que ese caso sí guarda. Acá se prueba el caso
      // realmente vacío: sin ninguna propiedad activa, nada para precargar.
      renderForm({ noActiveProperty: true });
      expect(sessionStorage.getItem('chat-first-message-draft')).toBeNull();
    });
  });
});
