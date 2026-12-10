/**
 * Diálogo "Conexión de propiedades" (ARCHITECTURE.md 12.5 / ui-plantilla.htm):
 * cada par de la política es un cable entre un chip Custom HTML y un chip
 * Plantillas/Triggers. Bug real: al entrar, el trazo no se veía porque los
 * cables se calculaban con getBoundingClientRect() a mitad de la animación de
 * apertura; el doble rAF fuerza un recalculo cuando el layout ya asentó.
 * Pedido explícito: cada cable un color distinto.
 */
import { describe, it, expect, vi } from 'vitest';
import { render, waitFor } from '@testing-library/react';
import { TagSplitPolicyDialog } from './tag-split-policy-dialog';
import type { GtmProperty } from '../lib/types';

function property(alias: string): GtmProperty {
  return {
    alias,
    accountId: 'a',
    containerId: 'c',
    credentialsRef: 'r',
    activeWorkspaceId: 'ws',
    qaEnvironmentId: null,
    organizationId: null,
    containerPublicId: null,
    baseUrl: null,
    description: null,
    taggingStyles: ['sdk'],
  };
}

function renderDialog(initialState: { customHtmlProperty: string; listenerProperty: string }[]) {
  const properties = [
    property('tienda-online'),
    property('landing-campanas'),
    property('blog'),
  ];
  return render(
    <TagSplitPolicyDialog
      open
      onOpenChange={vi.fn()}
      properties={properties}
      initialState={initialState}
      onApply={vi.fn()}
    />
  );
}

describe('TagSplitPolicyDialog', () => {
  it('bug real: al entrar dibuja un trazo por cada par (tras asentarse el layout) y cada cable usa un color distinto', async () => {
    renderDialog([{ customHtmlProperty: 'tienda-online', listenerProperty: 'landing-campanas' }]);

    const cable = await waitFor(() => {
      const path = document.querySelector('[data-cable="tienda-online-landing-campanas"]');
      expect(path).not.toBeNull();
      return path;
    });
    expect(cable?.getAttribute('class')).toMatch(/^stroke-(success|info|warning|destructive|primary)$/);
  });

  it('con varios pares, los trazos usan colores distintos entre sí', async () => {
    renderDialog([
      { customHtmlProperty: 'tienda-online', listenerProperty: 'landing-campanas' },
      { customHtmlProperty: 'landing-campanas', listenerProperty: 'blog' },
    ]);

    await waitFor(() => {
      expect(document.querySelectorAll('[data-cable]').length).toBe(2);
    });
    const colors = Array.from(document.querySelectorAll('[data-cable]')).map((el) => el.getAttribute('class'));
    expect(new Set(colors).size).toBe(2);
    expect(colors.every((c) => c && /^(stroke-success|stroke-info|stroke-warning|stroke-destructive|stroke-primary)$/.test(c))).toBe(true);
  });
});