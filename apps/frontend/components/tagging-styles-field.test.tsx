/**
 * Estilo de etiquetado de una propiedad: lectura, edición con al menos una
 * opción, sugerencia según lo publicado (carga, error, sin versión) y guardado.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithQueryClient } from '../test-utils';
import { TaggingStylesField, describeTaggingStyles } from './tagging-styles-field';

function jsonResponse(body: unknown, status = 200) {
  return { ok: status < 400, status, text: async () => JSON.stringify(body) };
}

const SUGGESTION = {
  sdkInstalled: false,
  sdkEventCount: 0,
  nativeEventCount: 4,
  nativeExamples: [],
  suggestedStyles: ['native'],
  allowedStyles: ['sdk'],
  liveVersionRead: true,
};

function stubFetch(handler: (url: string, init?: RequestInit) => ReturnType<typeof jsonResponse>) {
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => handler(url, init));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

beforeEach(() => vi.clearAllMocks());
afterEach(() => vi.unstubAllGlobals());

describe('describeTaggingStyles', () => {
  it('describe cada combinación en lenguaje simple', () => {
    expect(describeTaggingStyles(['sdk'])).toMatch(/SDK de/);
    expect(describeTaggingStyles(['native'])).toBe('Nativo de GTM');
    expect(describeTaggingStyles(['sdk', 'native'])).toBe('Ambos');
  });
});

describe('TaggingStylesField', () => {
  it('sin permiso de edición solo muestra la forma actual', () => {
    stubFetch(() => jsonResponse(SUGGESTION));
    renderWithQueryClient(<TaggingStylesField alias="tienda" styles={['native']} canEdit={false} />);
    expect(screen.getByText('Nativo de GTM')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Editar el estilo de etiquetado' })).toBeNull();
  });

  it('al editar muestra la sugerencia de lo publicado y permite aplicarla y guardarla', async () => {
    const fetchMock = stubFetch((url, init) => {
      if (init?.method === 'POST') return jsonResponse({ alias: 'tienda', taggingStyles: ['native'] });
      return jsonResponse(SUGGESTION);
    });
    const onSaved = vi.fn();
    renderWithQueryClient(<TaggingStylesField alias="tienda" styles={['sdk']} canEdit onSaved={onSaved} />);

    await userEvent.click(screen.getByRole('button', { name: 'Editar el estilo de etiquetado' }));
    expect(await screen.findByText(/Lo publicado tiene 0 eventos con el SDK y 4 tags nativos/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Guardar' })).toHaveProperty('disabled', true);

    await userEvent.click(screen.getByRole('button', { name: 'Usar la sugerencia' }));
    expect(screen.getByText(/dejará de instalar su SDK/)).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Guardar' }));

    await waitFor(() => expect(onSaved).toHaveBeenCalledWith({ alias: 'tienda', taggingStyles: ['native'] }));
    const post = fetchMock.mock.calls.find(([, init]) => init?.method === 'POST');
    expect(post?.[0]).toContain('/properties/tienda/tagging-styles');
    expect(JSON.parse(String(post?.[1]?.body))).toEqual({ styles: ['native'] });
  });

  it('no deja guardar sin ninguna forma y avisa por qué', async () => {
    stubFetch(() => jsonResponse(SUGGESTION));
    renderWithQueryClient(<TaggingStylesField alias="tienda" styles={['sdk']} canEdit />);

    await userEvent.click(screen.getByRole('button', { name: 'Editar el estilo de etiquetado' }));
    await userEvent.click(screen.getByRole('checkbox', { name: /SDK de/ }));

    expect(screen.getByRole('alert').textContent).toBe('Elige al menos un estilo de etiquetado.');
    expect(screen.getByRole('button', { name: 'Guardar' })).toHaveProperty('disabled', true);
  });

  it('con las dos formas explica que se elige por evento', async () => {
    stubFetch(() => jsonResponse(SUGGESTION));
    renderWithQueryClient(<TaggingStylesField alias="tienda" styles={['sdk']} canEdit />);

    await userEvent.click(screen.getByRole('button', { name: 'Editar el estilo de etiquetado' }));
    await userEvent.click(screen.getByRole('checkbox', { name: 'Nativo de GTM' }));

    expect(screen.getByText(/cada evento se arma como los parecidos/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Guardar' })).toHaveProperty('disabled', false);
  });

  it('si no se puede revisar el contenedor, lo dice y deja elegir igual', async () => {
    stubFetch(() => jsonResponse({ error: { message: 'falló' } }, 500));
    renderWithQueryClient(<TaggingStylesField alias="tienda" styles={['sdk']} canEdit />);

    await userEvent.click(screen.getByRole('button', { name: 'Editar el estilo de etiquetado' }));
    expect(await screen.findByText('No se pudo revisar lo publicado en GTM. Puedes elegir igual.')).toBeTruthy();
  });

  it('un contenedor sin versión publicada no muestra una sugerencia inventada', async () => {
    stubFetch(() => jsonResponse({ ...SUGGESTION, liveVersionRead: false }));
    renderWithQueryClient(<TaggingStylesField alias="tienda" styles={['sdk']} canEdit />);

    await userEvent.click(screen.getByRole('button', { name: 'Editar el estilo de etiquetado' }));
    expect(await screen.findByText(/Todavía no hay una versión publicada/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Usar la sugerencia' })).toBeNull();
  });
});
