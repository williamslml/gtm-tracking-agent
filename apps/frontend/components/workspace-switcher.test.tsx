/**
 * Solo debe aparecer si hay más de un workspace (ver el comentario del
 * componente y skill ui-component: sin ruido innecesario en el caso común).
 */
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { WorkspaceSwitcher } from './workspace-switcher';

describe('WorkspaceSwitcher', () => {
  it('no renderiza nada con 0 workspaces', () => {
    const { container } = render(<WorkspaceSwitcher workspaces={[]} activeWorkspaceId={null} onChange={vi.fn()} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('no renderiza nada con exactamente 1 workspace (el caso común)', () => {
    const { container } = render(
      <WorkspaceSwitcher
        workspaces={[{ workspaceId: 'ws1', name: 'Default Workspace' }]}
        activeWorkspaceId="ws1"
        onChange={vi.fn()}
      />
    );
    expect(container).toBeEmptyDOMElement();
  });

  it('con más de un workspace, muestra el selector con ambas opciones', () => {
    render(
      <WorkspaceSwitcher
        workspaces={[
          { workspaceId: 'ws1', name: 'Default Workspace' },
          { workspaceId: 'ws2', name: 'Cambio aislado: generate_lead' },
        ]}
        activeWorkspaceId="ws1"
        onChange={vi.fn()}
      />
    );

    expect(screen.getByLabelText('Workspace')).toBeInTheDocument();
  });
});
