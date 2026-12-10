/**
 * Sin este endpoint, `inngest.send()` (src/qa/routes.ts) encola eventos que
 * el runtime de Inngest nunca puede descubrir ni ejecutar — ver
 * src/qa/inngest-route.ts. Este test solo confirma que la ruta quedó
 * registrada fuera de /api/* (Inngest firma sus propias requests, no manda
 * cookie de Better Auth) — invocar el handler real de Inngest vía
 * app.inject() no es viable acá: hace una llamada de red de introspección
 * que cuelga sin un Dev Server real corriendo (mismo motivo por el que
 * inngest-functions.test.ts es solo un smoke test — ver TESTING.md, el
 * runtime real se verifica a mano con `npx inngest-cli dev`).
 */
import { describe, expect, it } from 'vitest';
import { buildServer } from '../src/server.js';

describe('ruta de Inngest', () => {
  it('/inngest queda registrada fuera del gate de sesión de /api/*', () => {
    const app = buildServer();

    expect(app.hasRoute({ method: 'GET', url: '/inngest' })).toBe(true);
    expect(app.hasRoute({ method: 'POST', url: '/inngest' })).toBe(true);
    expect(app.hasRoute({ method: 'PUT', url: '/inngest' })).toBe(true);
  });
});
