/**
 * Popup de instalación del SDK: el botón "Copiar" vive en el footer y copia
 * el contenido del tab activo (GTM por defecto, HEAD al cambiar de tab).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithQueryClient } from '../test-utils';
import { Dialog, DialogContent } from './ui/dialog';
import { SdkInstallOptions } from './sdk-install-options';

const GTM_TAG = '<script>window.trackerQueue=[]</script>';
const HEAD_SNIPPET = '<link rel="preconnect" href="https://sdk.example.com">';

function jsonResponse(body: unknown) {
  return { ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) };
}

function renderOptions(onBack = vi.fn()) {
  return renderWithQueryClient(
    <Dialog open>
      <DialogContent>
        <SdkInstallOptions propertyAlias="sitio-web" onBack={onBack} />
      </DialogContent>
    </Dialog>
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue(jsonResponse({ gtmTagHtml: GTM_TAG, headSnippet: HEAD_SNIPPET }))
  );
  // `navigator.clipboard` no existe en jsdom: se define como propiedad
  // configurable (con `Object.assign` el stub no se aplica).
  Object.defineProperty(navigator, 'clipboard', {
    value: { writeText: vi.fn().mockResolvedValue(undefined) },
    configurable: true,
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('SdkInstallOptions', () => {
  it('copia el tag de GTM con el tab GTM seleccionado por defecto', async () => {
    renderOptions();

    // El botón arranca deshabilitado hasta que llega el contenido.
    const copy = await screen.findByRole('button', { name: 'Copiar el tag de GTM' });
    await waitFor(() => expect(copy).not.toBeDisabled());
    await userEvent.click(copy);

    await waitFor(() => expect(navigator.clipboard.writeText).toHaveBeenCalledWith(GTM_TAG));
  });

  it('al cambiar al tab Header copia el snippet del head', async () => {
    renderOptions();

    await userEvent.click(await screen.findByRole('tab', { name: 'Header' }));
    const copy = await screen.findByRole('button', { name: 'Copiar el fragmento del head' });
    await waitFor(() => expect(copy).not.toBeDisabled());
    await userEvent.click(copy);

    await waitFor(() => expect(navigator.clipboard.writeText).toHaveBeenCalledWith(HEAD_SNIPPET));
  });

  it('el "Volver" del footer regresa al detalle de la propiedad', async () => {
    const onBack = vi.fn();
    renderOptions(onBack);

    await userEvent.click(await screen.findByRole('button', { name: /Volver/ }));

    expect(onBack).toHaveBeenCalled();
  });
});
