/**
 * Blindaje del prompt del chat por sección.
 *
 * El prompt es la especificación de comportamiento del chat y vive en su módulo
 * (`ai/chat-prompt.ts`) desde el paso 1. Este test fija lo que NO se puede perder
 * sin darse cuenta: los títulos de cada bloque, los 9 pares antipatrón/patrón, el
 * chequeo previo a responder, y un PRESUPUESTO de tamaño por bloque (la red para
 * poder recortar en el paso 3 midiendo, en vez de a ojo).
 *
 * Los presupuestos son el tamaño actual medido + margen: si alguien agrega texto
 * de más, el test lo dice con el número.
 */
import { describe, expect, it } from 'vitest';
import { CHAT_SYSTEM_PROMPT, MONITORING_SYSTEM_PROMPT, NATIVE_TAGGING_GUIDE } from '../src/ai/chat-prompt.js';
import { buildSystemPrompt, buildTaggingStyleLine } from '../src/ai/chat-system-prompt.js';
import {
  CHAT_SYSTEM_PROMPT as DESDE_CHAT,
  MONITORING_SYSTEM_PROMPT as MONITORING_DESDE_CHAT,
} from '../src/ai/chat.js';

/** Bloques separados por línea vacía (así se detectaron al medir). */
const bloques = (texto: string) => texto.split(/\n{2,}/);

function bloqueQueEmpiezaCon(texto: string, inicio: string): string | undefined {
  return bloques(texto).find((bloque) => bloque.trimStart().startsWith(inicio));
}

describe('prompt del chat general', () => {
  it('mantiene los títulos de sus secciones (si se renombra una, este test lo dice)', () => {
    for (const titulo of [
      'Reglas estrictas:',
      'Cómo hablarle al usuario',
      'Antipatrones (PROHIBIDO responder así)',
      'Traduce siempre estos términos',
      'Formato: SIEMPRE legible',
      'Chequeo obligatorio ANTES de mandar cualquier respuesta',
      'Identificación del elemento',
      'Alcance del trigger según el formulario',
      'Destinos por plataforma',
      'Robustez y estabilidad',
      'No inventes información',
      'Último recordatorio sobre CÓMO responder',
      'Recordatorio final',
    ]) {
      expect(CHAT_SYSTEM_PROMPT, `falta la sección "${titulo}"`).toContain(titulo);
    }
  });

  it('conserva los 9 pares antipatrón/patrón y el caso 9 de la sesión real', () => {
    const antipatrones = CHAT_SYSTEM_PROMPT.match(/ANTIPATRÓN \(prohibido/g) ?? [];
    expect(antipatrones).toHaveLength(9);
    expect(CHAT_SYSTEM_PROMPT).toContain('9) Nunca afirmes');
  });

  it('conserva el chequeo previo a responder y su punto 6 (antipatrones)', () => {
    const chequeo = bloqueQueEmpiezaCon(CHAT_SYSTEM_PROMPT, 'Chequeo obligatorio ANTES');
    expect(chequeo).toBeDefined();
    expect(chequeo ?? '').toContain('¿Coincide con alguno de los 9 antipatrones de arriba?');
  });

  it('respeta el presupuesto de tamaño (es la red para recortar en el paso 3)', () => {
    // Total: 64.820 al 2026-09-19. Margen chico a propósito: un prompt que engorda
    // sin control se paga en cada paso del turno (hasta 8 por turno).
    expect(CHAT_SYSTEM_PROMPT.length).toBeLessThanOrEqual(68_000);
    const presupuestos: Array<[string, number]> = [
      ['Destinos por plataforma', 14_000], // hoy 13.056
      ['Reglas estrictas:', 8_000], // hoy 7.258
      ['Qué genera el chat por evento', 7_000], // hoy 6.586
      ['Después del dataLayer push', 5_500], // hoy 5.079
      ['Chequeo obligatorio ANTES', 1_600], // hoy 1.440
      ['Cómo hablarle al usuario', 900], // hoy 789
    ];
    for (const [titulo, tope] of presupuestos) {
      const bloque = bloqueQueEmpiezaCon(CHAT_SYSTEM_PROMPT, titulo);
      if (!bloque) {
        throw new Error(`no se encontró el bloque "${titulo}"`);
      }
      expect(bloque.length, `el bloque "${titulo}" superó su presupuesto`).toBeLessThanOrEqual(tope);
    }
  });
});

describe('prompt de monitoreo', () => {
  it('mantiene sus 6 bloques', () => {
    for (const titulo of [
      'Eres el analista conversacional',
      'Reglas estrictas:',
      'Cómo diagnosticar:',
      'Qué puedes responder:',
      'Lo que NO puedes hacer:',
      'Formato de respuesta:',
    ]) {
      expect(MONITORING_SYSTEM_PROMPT, `falta la sección "${titulo}"`).toContain(titulo);
    }
    expect(bloques(MONITORING_SYSTEM_PROMPT)).toHaveLength(6);
  });

  it('respeta su presupuesto de tamaño', () => {
    expect(MONITORING_SYSTEM_PROMPT.length).toBeLessThanOrEqual(4_200); // hoy 3.828
  });
});

describe('separación del prompt (paso 1)', () => {
  it('`chat.ts` re-exporta exactamente los mismos prompts', () => {
    expect(DESDE_CHAT).toBe(CHAT_SYSTEM_PROMPT);
    expect(MONITORING_DESDE_CHAT).toBe(MONITORING_SYSTEM_PROMPT);
  });
});

describe('estilo de etiquetado en el prompt', () => {
  const base = { role: 'editor' as const, baseUrl: 'https://sitio.com' };

  it('solo sdk: el prompt queda como siempre, sin la guía nativa', () => {
    expect(buildTaggingStyleLine([{ propertyAlias: 'Tienda', taggingStyles: ['sdk'] }])).toBe('');
    const prompt = buildSystemPrompt([{ propertyAlias: 'Tienda', ...base, taggingStyles: ['sdk'] }], ['Tienda']);
    expect(prompt).not.toContain(NATIVE_TAGGING_GUIDE);
  });

  it('solo nativa: suma la guía nativa y no pide el SDK', () => {
    const prompt = buildSystemPrompt([{ propertyAlias: 'Tienda', ...base, taggingStyles: ['native'] }], ['Tienda']);
    expect(prompt).toContain(NATIVE_TAGGING_GUIDE);
    expect(prompt).toContain('- Tienda: native (al usuario: «Nativo de GTM»; tag de la plataforma con un trigger de GTM)');
    expect(prompt).toContain('no llames a gtm_ensure_tracking_sdk_installed');
  });

  it('híbrida: elige por evento siguiendo el contenedor o preguntando una vez', () => {
    const line = buildTaggingStyleLine([{ propertyAlias: 'Tienda', taggingStyles: ['sdk', 'native'] }]);
    expect(line).toContain('- Tienda: sdk (al usuario: «SDK de GTM Tracking Agent»; SDK + Custom HTML) y native');
    expect(line).toContain('gtm_detect_tagging_style');
    expect(line).toContain('pregúntale una sola vez');
    expect(line).toContain(NATIVE_TAGGING_GUIDE);
  });

  it('la guía nativa cubre activador, integradas, etiqueta y QA por red, y respeta su presupuesto', () => {
    for (const fragment of ['gtm_create_trigger', 'gtm_update_trigger', 'gtm_enable_built_in_variables', "taggingStyle 'native'", 'platformExpectations', 'Nunca Custom HTML']) {
      expect(NATIVE_TAGGING_GUIDE).toContain(fragment);
    }
    expect(NATIVE_TAGGING_GUIDE.length).toBeLessThanOrEqual(4_500);
  });
});
