import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('./connection-panel', () => ({ ConnectionPanel: () => <div>Contenido de conexión</div>, AiModelSection: () => null }));
vi.mock('./notification-preferences-panel', () => ({
  NotificationPreferencesPanel: () => <div>Contenido de notificaciones</div>,
}));
vi.mock('./members-panel', () => ({ MembersPanel: () => <div>Contenido de miembros</div> }));

import { SettingsPanel } from './settings-panel';

describe('SettingsPanel', () => {
  it('distribuye las tres pestañas en horizontal sin hacer que cada una ocupe una pantalla completa', () => {
    render(<SettingsPanel />);

    const tabs = screen.getAllByRole('tab');
    expect(tabs).toHaveLength(3);
    for (const tab of tabs) {
      expect(tab).toHaveClass('min-w-max', 'flex-1', 'lg:w-full', 'lg:flex-none');
      expect(tab).not.toHaveClass('w-full', 'shrink-0');
    }
  });

  it('mantiene navegables las tres secciones', async () => {
    const user = userEvent.setup();
    render(<SettingsPanel />);

    await user.click(screen.getByRole('tab', { name: 'Notificaciones' }));
    expect(screen.getByText('Contenido de notificaciones')).toBeVisible();

    await user.click(screen.getByRole('tab', { name: 'Integrantes' }));
    expect(screen.getByText('Contenido de miembros')).toBeVisible();
  });
});
