import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { ProcessCard as Card } from '../lib/process-card';
import { ProcessCard } from './process-card';

const base: Card = { status: 'in_review', title: 'Medición del botón', summary: 'Falta decidir.', steps: [{ id: '1', label: 'Revisó la página', done: true }], details: [], readyToValidate: false, platformChoices: [], stages: [{ id: 'page', label: 'Revisión de la página', status: 'done', steps: [{ id: '1', label: 'Revisó la página', done: true }] }, { id: 'qa', label: 'Validación', status: 'pending', steps: [], note: 'En Pendientes' }] };

describe('ProcessCard', () => {
  it('muestra estado y pasos, y responde con la opción elegida', async () => {
    const onReply = vi.fn();
    render(<ProcessCard card={{ ...base, question: { text: '¿Medir también el pie?', options: ['Sí', 'No'] } }} actionable onReply={onReply} />);
    expect(screen.getByText('En revisión')).toBeVisible();
    // Lo que se hizo en cada etapa se ve al pulsarla.
    expect(screen.queryByText('Revisó la página')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /Revisión de la página/ }));
    expect(screen.getByText('Revisó la página')).toBeVisible();
    expect(screen.getByRole('dialog', { name: 'Revisión de la página' })).toBeVisible();
    await userEvent.keyboard('{Escape}');
    expect(screen.getByText('Listo')).toBeVisible();
    expect(screen.getByText('Pendiente')).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Sí' }));
    expect(onReply).toHaveBeenCalledWith('Sí');
  });

  it('una tarjeta que ya no es la última no admite respuesta', () => {
    render(<ProcessCard card={{ ...base, question: { text: '¿Medir también el pie?', options: ['Sí', 'No'] } }} actionable={false} onReply={vi.fn()} />);
    expect(screen.getByText('¿Medir también el pie?')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Sí' })).not.toBeInTheDocument();
  });

  it('pide un dato y lo envía', async () => {
    const onReply = vi.fn();
    render(
      <ProcessCard
        card={{ ...base, status: 'pending', request: { text: 'Envía la dirección de pruebas', items: [], field: 'url' } }}
        actionable
        onReply={onReply}
      />
    );
    await userEvent.type(screen.getByLabelText('Envía la dirección de pruebas'), 'https://pruebas.ejemplo.com');
    await userEvent.click(screen.getByRole('button', { name: 'Enviar' }));
    expect(onReply).toHaveBeenCalledWith('https://pruebas.ejemplo.com');
  });

  it('guarda los datos técnicos detrás de «Detalles»', async () => {
    render(<ProcessCard card={{ ...base, details: [{ label: 'Elemento', value: 'button.comprar' }] }} actionable onReply={vi.fn()} />);
    expect(screen.queryByText('button.comprar')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Detalles' }));
    expect(screen.getByText('button.comprar')).toBeVisible();
  });
});
