/**
 * Setup global de Vitest: DB en memoria y credenciales dummy para que
 * los módulos que leen `process.env` al importarse (db/client.ts,
 * gtm/client.ts) no fallen en tests que no ejercitan la integración real.
 */
process.env.DATABASE_URL = ':memory:';
process.env.GOOGLE_SERVICE_ACCOUNT_JSON =
  process.env.GOOGLE_SERVICE_ACCOUNT_JSON ?? JSON.stringify({ client_email: 'test@example.com', private_key: 'test' });
process.env.GOOGLE_PUBLISH_SERVICE_ACCOUNT_JSON =
  process.env.GOOGLE_PUBLISH_SERVICE_ACCOUNT_JSON ??
  JSON.stringify({ client_email: 'publish-test@example.com', private_key: 'test' });
// Monitoreo GA4 (Fase 7) — SA readonly separada, ver ga4/client.ts.
process.env.GOOGLE_GA4_SERVICE_ACCOUNT_JSON =
  process.env.GOOGLE_GA4_SERVICE_ACCOUNT_JSON ??
  JSON.stringify({ client_email: 'ga4-test@example.com', private_key: 'test' });
process.env.LOG_LEVEL = 'silent';
// Clave de 32 bytes en base64, dummy — ver src/lib/crypto.ts.
process.env.CREDENTIALS_ENCRYPTION_KEY =
  process.env.CREDENTIALS_ENCRYPTION_KEY ?? Buffer.alloc(32, 7).toString('base64');
// Secreto dummy para Better Auth (src/auth/auth.ts) — evita que cada test
// genere uno random distinto y rompa la firma de sesiones entre corridas.
process.env.BETTER_AUTH_SECRET = process.env.BETTER_AUTH_SECRET ?? Buffer.alloc(32, 9).toString('base64');
process.env.APP_BASE_URL = process.env.APP_BASE_URL ?? 'http://localhost:3011';

// Aplica la migración real generada desde src/db/schema.ts a la DB en
// memoria de los tests, para no duplicar el DDL a mano.
const { migrate } = await import('drizzle-orm/better-sqlite3/migrator');
const { db } = await import('../src/db/client.js');
migrate(db, { migrationsFolder: './drizzle' });
