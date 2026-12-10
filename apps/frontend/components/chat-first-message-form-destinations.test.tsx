/**
 * Destinos en el formulario del primer mensaje. Desde 2026-09-18 acá SOLO se
 * eligen las conexiones ya configuradas (más "Otros"): el alta de plataformas
 * vive en el detalle de la propiedad → Plataformas, así que el formulario no
 * registra consentimientos ni pide IDs.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithQueryClient } from '../test-utils';
import { ChatFirstMessageForm } from './chat-first-message-form';
import { useKnowledge, type Knowledge } from '../hooks/use-knowledge';
import { composeDestinationsLine, DESTINATION_PLATFORMS } from '../lib/destination-platforms';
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

const CONNECTIONS = [
  { id: 'c1', platform: 'ga4', platformId: 'G-1', alias: 'GA4 - Tienda', revokedAt: null },
  { id: 'c2', platform: 'meta', platformId: 'pixel-1', alias: null, revokedAt: null },
];

/** El cliente HTTP lee `response.text()`, así que el mock lo expone. */
function jsonResponse(body: unknown) {
  return { ok: true, status: 200, text: async () => JSON.stringify(body) };
}

function mockConnections(consents = CONNECTIONS) {
  return vi.fn(async () => jsonResponse({ consents }));
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(useKnowledge).mockReturnValue({ data: EMPTY_KNOWLEDGE } as never);
  vi.stubGlobal('fetch', mockConnections());
});

afterEach(() => {
  vi.unstubAllGlobals();
});

/** Completa los campos obligatorios del formulario para poder enviar. */
async function fillRequiredFields() {
  await userEvent.type(screen.getByLabelText('Trigger'), 'el botón Comprar');
  await userEvent.type(screen.getByLabelText('Página'), 'ejemplo.com/');
  await userEvent.click(screen.getByLabelText('Interacción'));
  await userEvent.click(within(screen.getByRole('dialog')).getByText('Un clic'));
}

describe('composeDestinationsLine', () => {
  it('arma la línea con las conexiones y con "Otros", y la omite si no hay nada elegido', () => {
    expect(composeDestinationsLine()).toBe('');
    const connection = { id: 'c1', platform: 'ga4', platformId: 'G-1', alias: 'GA4 - Tienda' };
    expect(composeDestinationsLine([connection])).toBe('Enviar a: GA4 - Tienda.');
    expect(composeDestinationsLine([connection], { other: true })).toBe(
      'Enviar a: GA4 - Tienda, Otros (otra plataforma).'
    );
    expect(composeDestinationsLine([], { other: true })).toBe('Enviar a: Otros (otra plataforma).');
  });

  it('lista las 10 plataformas del catálogo, cada una con su etiqueta de ID', () => {
    expect(DESTINATION_PLATFORMS.map((platform) => platform.id)).toEqual([
      'ga4',
      'google_ads',
      'floodlight',
      'meta',
      'tiktok',
      'bing',
      'clarity',
      'linkedin',
      'x_ads',
      'custom',
    ]);
    expect(DESTINATION_PLATFORMS.every((platform) => platform.idLabel.length > 0)).toBe(true);
  });
});

describe('ChatFirstMessageForm — destinos', () => {
  it('el desplegable lista las conexiones configuradas y el check "Otros"', async () => {
    renderWithQueryClient(
      <ChatFirstMessageForm activeProperty={PROPERTY} platformAlias={PROPERTY.alias} onSubmit={vi.fn()} />
    );

    await userEvent.click(screen.getByLabelText('Plataforma'));

    // El disparador y el título del diálogo dicen lo mismo: se acota al diálogo.
    const dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findByText('Elige a dónde enviar')).toBeTruthy();
    expect(await screen.findByLabelText('Enviar a GA4 - Tienda')).toBeTruthy();
    // Sin alias, la etiqueta es plataforma + ID.
    expect(screen.getByLabelText('Enviar a Meta (pixel-1)')).toBeTruthy();
    expect(screen.getByLabelText('Enviar a Otros')).toBeTruthy();
  });

  it('ya no permite dar de alta plataformas nuevas (sin IDs ni "Guardar destino")', async () => {
    renderWithQueryClient(
      <ChatFirstMessageForm activeProperty={PROPERTY} platformAlias={PROPERTY.alias} onSubmit={vi.fn()} />
    );

    await userEvent.click(screen.getByLabelText('Plataforma'));
    await screen.findByLabelText('Enviar a Otros');

    // No aparece ninguna plataforma del catálogo que no esté conectada, ni
    // campos de ID, ni el aviso de "agregar una plataforma nueva".
    expect(screen.queryByLabelText('Enviar a Clarity')).toBeNull();
    expect(screen.queryByText('Agregar una plataforma nueva')).toBeNull();
    expect(screen.queryByLabelText('Project ID de Clarity')).toBeNull();
  });

  it('refleja el conteo de destinos seleccionados (conexiones + Otros)', async () => {
    renderWithQueryClient(
      <ChatFirstMessageForm activeProperty={PROPERTY} platformAlias={PROPERTY.alias} onSubmit={vi.fn()} />
    );

    await userEvent.click(screen.getByLabelText('Plataforma'));
    await userEvent.click(await screen.findByLabelText('Enviar a GA4 - Tienda'));
    await userEvent.click(screen.getByLabelText('Enviar a Otros'));
    await userEvent.click(screen.getByRole('button', { name: 'Listo' }));

    expect(screen.getByLabelText('Plataforma').textContent).toContain('2 destinos seleccionados');
  });

  it('al enviar incluye las conexiones elegidas y "Otros" en el mensaje', async () => {
    const onSubmit = vi.fn();
    renderWithQueryClient(
      <ChatFirstMessageForm activeProperty={PROPERTY} platformAlias={PROPERTY.alias} onSubmit={onSubmit} />
    );

    await fillRequiredFields();
    await userEvent.click(screen.getByLabelText('Plataforma'));
    await userEvent.click(await screen.findByLabelText('Enviar a GA4 - Tienda'));
    await userEvent.click(screen.getByLabelText('Enviar a Otros'));
    await userEvent.click(screen.getByRole('button', { name: 'Listo' }));
    await userEvent.click(screen.getByRole('button', { name: 'Enviar' }));

    await waitFor(() => expect(onSubmit).toHaveBeenCalled());
    expect(String(onSubmit.mock.calls[0][0])).toContain(
      'Enviar a: GA4 - Tienda, Otros (otra plataforma).'
    );
  });

  it('sin conexiones avisa que todavía no hay plataformas conectadas', async () => {
    vi.stubGlobal('fetch', mockConnections([]));

    renderWithQueryClient(
      <ChatFirstMessageForm activeProperty={PROPERTY} platformAlias={PROPERTY.alias} onSubmit={vi.fn()} />
    );

    await userEvent.click(screen.getByLabelText('Plataforma'));

    expect(await screen.findByText('Todavía no tienes plataformas conectadas.')).toBeTruthy();
    expect(screen.getByLabelText('Enviar a Otros')).toBeTruthy();
  });
});
