/**
 * Config de Vitest propia de `ui/` — separada de la raíz (`vitest.config.ts`,
 * entorno `node`, apunta a `tests/` del backend) porque los componentes
 * necesitan `jsdom` (DOM real) y el plugin de React para JSX/TSX. Antes de
 * esto, `ui/` no tenía ningún test automatizado — verificación manual en
 * browser por fase, ver apps/frontend/README.md.
 */
import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  test: {
    environment: 'jsdom',
    setupFiles: ['./vitest.setup.ts'],
    include: ['**/*.test.{ts,tsx}'],
    exclude: ['node_modules', '.next'],
    // React Testing Library registra su cleanup automático (desmonta el
    // render anterior antes de cada test) enganchándose al afterEach
    // global — sin esto, los renders se acumulan entre tests del mismo
    // archivo y las queries por texto/rol empiezan a encontrar duplicados.
    globals: true,
    // Mismo gap real encontrado en apps/backend/vitest.config.ts: sin límite,
    // vitest lanza un fork por CPU lógica — con 25 archivos (varios con
    // varias interacciones reales secuenciales de Testing Library/Radix)
    // compitiendo a la vez, algunos tests puntuales superaban su timeout de
    // forma intermitente por contención de CPU real, no por un bug propio.
    maxWorkers: 2,
    // Radix/Testing Library y jsdom consumen bastante memoria por archivo;
    // serializar archivos evita errores de arranque de workers bajo carga.
    fileParallelism: false,
    // Gap real encontrado además de lo de arriba: el default de 5000ms es
    // demasiado ajustado para un test que abre un <Select> real de Radix y
    // hace 2-3 ciclos de elegir opción, o que espera un debounce real (ver
    // useUsernameAvailability, ~400ms) — no es un bug del componente ni un
    // mock faltante, es que la interacción real simplemente tarda más que
    // eso, y varía según qué más esté corriendo en la máquina en ese
    // momento. Afectó tests en varios archivos distintos (no solo los 5 que
    // ya tenían timeout puntual), así que el default global sube en vez de
    // seguir agregando timeouts test por test.
    testTimeout: 10000,
  },
});
