import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    setupFiles: ['./tests/setup.ts'],
    include: ['tests/**/*.test.ts'],
    exclude: ['node_modules'],
    // Presupuestos globales explícitos (igual que `maxWorkers` abajo: es
    // contención real de CPU, no hangs): esta suite hace trabajo de verdad —
    // Better Auth con hashing de contraseñas (argon2/scrypt, caro a propósito),
    // SQLite, y tests con Chromium real (Playwright). Con 8 forks en paralelo,
    // tests que en aislamiento tardan milisegundos superan el default (5s por
    // test, 10s por hook) y fallan por tiempo en vez de por lógica — pasó con
    // `auth.org-lifecycle.test.ts` (test > 5s), `session-auth.test.ts` (test >
    // 5s) y `gtm.onboarding-routes.test.ts` (hook > 10s), los tres verdes en
    // aislamiento. Un hang real sigue fallando, solo tarda más en hacerlo.
    testTimeout: 30_000,
    hookTimeout: 60_000,
    // Gap real encontrado: con el default (un fork por CPU lógica), varios
    // archivos que construyen una instancia real de Better Auth y corren
    // hashing de contraseña real (argon2/scrypt, deliberadamente costoso en
    // CPU) terminaban compitiendo al mismo tiempo — eso hacía que tests sin
    // ninguna relación entre sí (auth.unverified-account-cleanup.test.ts,
    // gtm.google-account-replacement.test.ts) tardaran 25s+ y superaran
    // hasta un timeout de 20s ya generoso. No era un hang de esos tests ni
    // flakiness — era contención real de CPU entre procesos de la propia
    // suite. Limitar los forks concurrentes reduce esa competencia.
    // Los archivos comparten una SQLite en memoria y algunos inicializan
    // Better Auth con hashing costoso. La ejecución por archivo en paralelo
    // volvió intermitentes los tests aunque cada archivo aislado pasara.
    maxWorkers: 4,
    fileParallelism: false,
  },
});
