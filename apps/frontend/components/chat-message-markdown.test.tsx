/**
 * Bug real encontrado y confirmado (2026-09-15, reportado por el usuario:
 * "Las respuestas tienen mal formato, no es nada legible"): chat-panel.tsx
 * mostraba el texto de la respuesta del asistente sin parsear Markdown — los
 * asteriscos de negrita y los guiones de viñeta se veían literales en
 * pantalla en vez de renderizarse. Este componente es el fix.
 */
import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { ChatMessageMarkdown } from './chat-message-markdown';

describe('ChatMessageMarkdown', () => {
  it('renderiza negrita como <strong>, nunca los asteriscos literales', () => {
    render(<ChatMessageMarkdown text="Encontré el botón **«Comenzar a estudiar»**." />);

    const strong = screen.getByText('«Comenzar a estudiar»');
    expect(strong.tagName).toBe('STRONG');
    expect(screen.queryByText(/\*\*/)).not.toBeInTheDocument();
  });

  it('renderiza una lista de viñetas como <ul><li>, nunca los guiones literales', () => {
    render(<ChatMessageMarkdown text={'Preparé su seguimiento para registrar:\n- Los clics en ese botón.\n- La ubicación dentro de la página.'} />);

    const list = screen.getByRole('list');
    expect(list.tagName).toBe('UL');
    expect(screen.getAllByRole('listitem')).toHaveLength(2);
    expect(screen.getByText('Los clics en ese botón.')).toBeInTheDocument();
  });

  it('renderiza una lista numerada como <ol><li>', () => {
    render(<ChatMessageMarkdown text={'Para validarlo:\n1. Entra a **Pendientes**.\n2. Haz clic en el botón real.'} />);

    const list = screen.getByRole('list');
    expect(list.tagName).toBe('OL');
    expect(screen.getAllByRole('listitem')).toHaveLength(2);
  });

  it('separa párrafos distintos (línea en blanco) en elementos <p> separados', () => {
    render(<ChatMessageMarkdown text={'Primer párrafo.\n\nSegundo párrafo.'} />);

    expect(screen.getByText('Primer párrafo.').tagName).toBe('P');
    expect(screen.getByText('Segundo párrafo.').tagName).toBe('P');
  });

  it('un texto simple sin Markdown se muestra igual, sin romper nada', () => {
    render(<ChatMessageMarkdown text="Listo, quedó registrado." />);
    expect(screen.getByText('Listo, quedó registrado.')).toBeInTheDocument();
  });

  it('bug real encontrado y confirmado (2026-09-15, con captura: "el texto fuera del cuadro de chat"): un bloque de código con comillas triples (ej. un selector largo en una sola línea) se ajusta dentro de la burbuja en vez de desbordarse — <pre> por default tiene white-space:pre sin wrap', () => {
    const longSelector = 'html > body:nth-of-type(1) > div.min-h-screen > div.mx-auto > header.space-y-6 > div.flex > a.inline-flex';
    render(<ChatMessageMarkdown text={'```\n' + longSelector + '\n```'} />);

    const pre = screen.getByText(longSelector).closest('pre');
    expect(pre).not.toBeNull();
    expect(pre?.className).toContain('whitespace-pre-wrap');
    expect(pre?.className).toContain('break-all');
    expect(pre?.className).toContain('overflow-x-auto');
  });

  it('no carga imágenes de la respuesta: la URL podría filtrar datos a otro sitio', () => {
    const { container } = render(<ChatMessageMarkdown text={'Mira ![captura](https://otro-sitio.test/?d=secreto)'} />);
    expect(container.querySelector('img')).toBeNull();
    expect(screen.getByText('captura')).toBeInTheDocument();
  });
});
