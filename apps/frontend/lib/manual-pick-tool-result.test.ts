import { describe, it, expect } from 'vitest';
import { extractManualPickRequest } from './manual-pick-tool-result';

function mcpToolResult(payload: unknown, isError = false): unknown {
  return { content: [{ type: 'text', text: JSON.stringify(payload) }], ...(isError ? { isError: true } : {}) };
}

/** Mismo shape que `DynamicToolUIPart` (ai@7) — todas las tools de este proyecto llegan como dynamic-tool, ver el comentario en manual-pick-tool-result.ts. */
function dynamicToolPart(toolName: string, output: unknown, toolCallId = '1'): unknown {
  return { type: 'dynamic-tool', toolCallId, toolName, state: 'output-available', input: {}, output };
}

describe('extractManualPickRequest', () => {
  it('encuentra el pickId/link cuando browser_request_manual_pick está entre las parts', () => {
    const parts = [
      dynamicToolPart('gtm_find_entity_by_name', mcpToolResult({ exactMatch: null }), '1'),
      dynamicToolPart(
        'browser_request_manual_pick',
        mcpToolResult({ pickId: 'pick-1', link: 'https://ejemplo.com/?tracker_pick=pick-1' }),
        '2'
      ),
    ];

    expect(extractManualPickRequest(parts)).toEqual({
      pickId: 'pick-1',
      link: 'https://ejemplo.com/?tracker_pick=pick-1',
    });
  });

  it('devuelve null sin ningún browser_request_manual_pick en las parts', () => {
    const parts = [dynamicToolPart('gtm_create_tag', mcpToolResult({ tagId: 't1' }))];

    expect(extractManualPickRequest(parts)).toBeNull();
  });

  it('ignora un browser_request_manual_pick que salió con error (isError)', () => {
    const parts = [dynamicToolPart('browser_request_manual_pick', mcpToolResult({ message: 'Rol insuficiente' }, true))];

    expect(extractManualPickRequest(parts)).toBeNull();
  });

  it('ignora una tool call todavía en curso (state distinto de output-available)', () => {
    const parts = [
      { type: 'dynamic-tool', toolCallId: '1', toolName: 'browser_request_manual_pick', state: 'input-available', input: {} },
    ];

    expect(extractManualPickRequest(parts)).toBeNull();
  });

  it('sin parts, devuelve null', () => {
    expect(extractManualPickRequest([])).toBeNull();
  });
});
