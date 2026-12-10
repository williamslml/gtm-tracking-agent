/**
 * Avatar por mensaje (pedido explícito, ver plantilla de referencia
 * UI-CHAT-PLANTILLA.htm) — el de IA usa el ícono Bot, el de usuario reusa el
 * mismo patrón visual de user-menu.tsx (inicial en un círculo con degradado
 * de primary).
 */
import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { ChatAvatar } from './chat-avatar';

describe('ChatAvatar', () => {
  it('muestra la inicial real del usuario para role="user"', () => {
    render(<ChatAvatar role="user" userInitial="H" />);
    expect(screen.getByText('H')).toBeInTheDocument();
  });

  it('muestra el ícono Bot para role="assistant", nunca una inicial', () => {
    const { container } = render(<ChatAvatar role="assistant" userInitial="H" />);
    expect(container.querySelector('svg')).not.toBeNull();
    expect(screen.queryByText('H')).not.toBeInTheDocument();
  });
});
