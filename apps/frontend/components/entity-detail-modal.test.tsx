import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { PauseCircle } from 'lucide-react';
import { EntityDetailModal } from './entity-detail-modal';
import { contextQaBadge, contextQaStatus } from '../lib/context-qa-status';
import type { TagContext } from '../lib/tag-context';
import type { PendingItem } from '../lib/types';

function pendingItem(overrides: Partial<PendingItem> = {}): PendingItem {
  return {
    id: 'item-1',
    workspaceId: 'ws1',
    entityType: 'tag',
    entityId: 'tag-1',
    entityName: 'GA4 - purchase',
    requestedAt: new Date().toISOString(),
    qaStatus: 'pending',
    qaSpec: null,
    lastQaResult: null,
    ...overrides,
  };
}

function badgeFor(context: TagContext) {
  const status = contextQaStatus(context);
  return status ? contextQaBadge(status) : null;
}

describe('EntityDetailModal', () => {
  it('muestra parámetros (con el template resaltado), el trigger con su condición y el badge recibido por prop', async () => {
    const context: TagContext = {
      tag: {
        entity: { entityType: 'tag', entityId: 'tag-1', name: 'GA4 - purchase', raw: {} },
        pendingItem: pendingItem(),
      },
      triggers: [
        {
          entity: {
            entityType: 'trigger',
            entityId: 'trig-1',
            name: 'Click botón "Comprar"',
            raw: {
              type: 'CLICK',
              filter: [{ type: 'CONTAINS', parameter: [{ key: 'arg0', value: '{{Click Text}}' }, { key: 'arg1', value: 'Comprar' }] }],
            },
          },
        },
      ],
      parameters: [
        { key: 'currency', value: '{{dlv - moneda}}', kind: 'template', variableId: 'dlv - moneda' },
        { key: 'measurementId', value: 'G-1234', kind: 'literal' },
      ],
      variables: [{ entity: { entityType: 'variable', entityId: 'var-1', name: 'dlv - moneda', raw: {} } }],
    };

    render(<EntityDetailModal context={context} badge={badgeFor(context)} onOpenChange={vi.fn()} onOpenEvidence={vi.fn()} />);

    expect(screen.getByText('GA4 - purchase')).toBeInTheDocument();
    expect(screen.getByText('currency')).toBeInTheDocument();
    expect(screen.getByText('{{dlv - moneda}}')).toBeInTheDocument();
    expect(screen.getByText('G-1234')).toBeInTheDocument();
    // La variable no se repite en una sección aparte — ya se ve resaltada dentro del valor del parámetro (arriba, "{{dlv - moneda}}").
    expect(screen.queryByText('dlv - moneda')).not.toBeInTheDocument();
    expect(screen.getByText('Click botón "Comprar"')).toBeInTheDocument();
    expect(screen.getByText('Click Text')).toBeInTheDocument();
    expect(screen.getByText('contiene')).toBeInTheDocument();
    expect(screen.getByText('Estado y trigger')).toBeInTheDocument();
    expect(screen.getByText('Pendiente')).toBeInTheDocument();
  });

  it('el badge lo decide quien lo usa — con el resultado de publicación de Aprobación en vez del estado de QA', () => {
    const context: TagContext = {
      tag: { entity: { entityType: 'tag', entityId: 'tag-1', name: 'GA4 - purchase', raw: {} }, pendingItem: pendingItem({ qaStatus: 'approved' }) },
      triggers: [],
      parameters: [],
      variables: [],
    };

    render(
      <EntityDetailModal
        context={context}
        badge={{ label: 'Pausado', variant: 'destructive', icon: PauseCircle }}
        onOpenChange={vi.fn()}
        onOpenEvidence={vi.fn()}
      />
    );

    expect(screen.getByText('Pausado')).toBeInTheDocument();
    // No debe mostrar el estado de QA ("Aprobado") — la fuente de verdad acá es el badge recibido por prop.
    expect(screen.queryByText('Aprobado')).not.toBeInTheDocument();
  });

  it('el ID de medición/Pixel ID nunca va en Parámetros — se separa en su propia sección', () => {
    const context: TagContext = {
      tag: { entity: { entityType: 'tag', entityId: 'tag-1', name: 'GA4 - purchase', raw: {} }, pendingItem: pendingItem() },
      triggers: [],
      parameters: [
        { key: 'currency', value: '{{dlv - moneda}}', kind: 'template', variableId: 'dlv - moneda' },
        { key: 'measurementIdOverride', value: '{{GA4 - Measurement ID}}', kind: 'template', variableId: 'GA4 - Measurement ID' },
      ],
      variables: [],
    };

    render(<EntityDetailModal context={context} badge={badgeFor(context)} onOpenChange={vi.fn()} onOpenEvidence={vi.fn()} />);

    expect(screen.getByText('ID de medición')).toBeInTheDocument();
    expect(screen.getByText('{{GA4 - Measurement ID}}')).toBeInTheDocument();
    // El ID de medición no cuenta como fila de "Parámetros" — solo queda "currency".
    expect(screen.queryByText('measurementIdOverride')).not.toBeInTheDocument();
    expect(screen.getByText('currency')).toBeInTheDocument();
  });

  it('"Ver evidencia" llama a onOpenEvidence; sin pending item queda deshabilitado', async () => {
    const user = userEvent.setup();
    const onOpenEvidence = vi.fn();
    const context: TagContext = {
      tag: { entity: { entityType: 'tag', entityId: 'tag-1', name: 'GA4 - purchase', raw: {} }, pendingItem: pendingItem() },
      triggers: [],
      parameters: [],
      variables: [],
    };
    const { rerender } = render(
      <EntityDetailModal context={context} badge={badgeFor(context)} onOpenChange={vi.fn()} onOpenEvidence={onOpenEvidence} />
    );

    const button = screen.getByRole('button', { name: /Ver evidencia/ });
    expect(button).not.toBeDisabled();
    await user.click(button);
    expect(onOpenEvidence).toHaveBeenCalledTimes(1);

    const withoutPendingItem = { ...context, tag: { ...context.tag, pendingItem: undefined } };
    rerender(
      <EntityDetailModal
        context={withoutPendingItem}
        badge={badgeFor(withoutPendingItem)}
        onOpenChange={vi.fn()}
        onOpenEvidence={onOpenEvidence}
      />
    );
    expect(screen.getByRole('button', { name: /Ver evidencia/ })).toBeDisabled();
  });

  it('sin triggers ni parámetros, muestra los estados vacíos en vez de nada', () => {
    const context: TagContext = {
      tag: { entity: { entityType: 'tag', entityId: 'tag-1', name: 'GA4 - purchase', raw: {} }, pendingItem: pendingItem() },
      triggers: [],
      parameters: [],
      variables: [],
    };
    render(<EntityDetailModal context={context} badge={badgeFor(context)} onOpenChange={vi.fn()} onOpenEvidence={vi.fn()} />);

    expect(screen.getByText('Sin trigger asociado.')).toBeInTheDocument();
    expect(screen.getByText('Sin parámetros configurados.')).toBeInTheDocument();
  });

  it('un tag de Custom HTML muestra el código fuente en vez de parámetros', () => {
    const context: TagContext = {
      tag: {
        entity: {
          entityType: 'tag',
          entityId: 'tag-html',
          name: 'Custom HTML - pixel',
          raw: { type: 'html', parameter: [{ key: 'html', value: '<script>track();</script>' }] },
        },
        pendingItem: pendingItem({ entityId: 'tag-html' }),
      },
      triggers: [],
      parameters: [],
      variables: [],
    };
    render(<EntityDetailModal context={context} badge={badgeFor(context)} onOpenChange={vi.fn()} onOpenEvidence={vi.fn()} />);

    expect(screen.getByText('Código fuente')).toBeInTheDocument();
    expect(screen.getByText('<script>track();</script>')).toBeInTheDocument();
    expect(screen.queryByText('Parámetros')).not.toBeInTheDocument();
  });

  it('sin badge (ej. Aprobación en un tag sin resultado de publicación), no revienta y no muestra nada', () => {
    const context: TagContext = {
      tag: { entity: { entityType: 'tag', entityId: 'tag-1', name: 'GA4 - purchase', raw: {} } },
      triggers: [],
      parameters: [],
      variables: [],
    };
    render(<EntityDetailModal context={context} badge={null} onOpenChange={vi.fn()} onOpenEvidence={vi.fn()} />);

    expect(screen.getByText('Estado y trigger')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Ver evidencia/ })).toBeDisabled();
  });

  it('sin contexto (cerrado), no renderiza el diálogo', () => {
    render(<EntityDetailModal context={null} badge={null} onOpenChange={vi.fn()} onOpenEvidence={vi.fn()} />);
    expect(screen.queryByText('GA4 - purchase')).not.toBeInTheDocument();
  });
});
