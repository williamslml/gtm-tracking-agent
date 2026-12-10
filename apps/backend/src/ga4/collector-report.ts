/**
 * Utilidades del colector de GA4: runReport completo con reintentos, lotes de upsert y lectura de la cuota.
 */
import pRetry from 'p-retry';
import { getGa4Client } from './client.js';
import { type Ga4PropertyQuotaSnapshot } from './property-mapping.js';

/** Backoff exponencial + jitter (D2) para 429/5xx de `runReport` — `minTimeout` chico a propósito: la API ya devuelve `Retry-After` implícito vía el status, no hace falta esperar segundos enteros entre intentos para respetar el jitter real. */
export const RETRY_OPTIONS = { retries: 3, minTimeout: 200, factor: 2 } as const;

/**
 * Bug real de rendimiento corregido (2026-09-15, hallazgo del usuario:
 * "corrige ese flaky" sobre `ga4.collector.test.ts`, que venía marcado como
 * flakiness de contención de CPU): los `upsert*Rows` de este archivo hacían
 * un `await db.insert(...).onConflictDoUpdate(...)` POR FILA, en un loop
 * secuencial — con `BACKFILL_DAYS = 14` (ver `time.ts`), la primera corrida
 * de una propiedad nueva rellena hasta 14×24 = 336 filas de una sola
 * propiedad, cada una su propio round-trip await-ado. Bajo carga real de la
 * suite completa (otros archivos haciendo hashing de contraseña real,
 * `vitest.config.ts` ya lo documenta), 336 awaits secuenciales podían superar
 * incluso el timeout ya ampliado a 20s de ese test — no era ruido aleatorio,
 * era trabajo real e innecesariamente serializado. Los tres `upsert*Rows` de
 * este archivo ahora insertan en LOTES de `UPSERT_CHUNK_SIZE` filas con un
 * solo `onConflictDoUpdate` por lote (`set` con `sql\`excluded.col\`` — cada
 * fila del lote actualiza con SUS PROPIOS valores en conflicto, no un valor
 * fijo compartido). `500` es generoso contra cualquier límite real de
 * parámetros de SQLite (`SQLITE_MAX_VARIABLE_NUMBER`, 32766 en las builds
 * modernas de better-sqlite3) para las tablas de este archivo (6 columnas
 * como máximo por fila).
 */
export const UPSERT_CHUNK_SIZE = 500;

export function chunk<T>(items: T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) chunks.push(items.slice(i, i + size));
  return chunks;
}

export const REPORT_PAGE_SIZE = 100_000;

type ReportRequest = Parameters<ReturnType<typeof getGa4Client>['runReport']>[0];

/**
 * `runReport` completo, página por página y con reintentos. Con el relleno de
 * ceros, una respuesta truncada convertiría datos reales en caídas falsas: por
 * eso se lee todo o se lanza.
 */
export async function runFullReport(request: ReportRequest, retryOptions: Parameters<typeof pRetry>[1]) {
  const client = getGa4Client();
  const rows: NonNullable<Awaited<ReturnType<typeof client.runReport>>['report']['rows']> = [];
  for (;;) {
    const { report, propertyQuota } = await pRetry(
      () => client.runReport({ ...request, limit: REPORT_PAGE_SIZE, offset: rows.length }),
      retryOptions
    );
    const page = report.rows ?? [];
    rows.push(...page);
    const total = report.rowCount ?? rows.length;
    if (rows.length >= total) return { report: { ...report, rows }, propertyQuota };
    if (page.length === 0) {
      throw new Error(`GA4 devolvió ${rows.length} de ${total} filas: reporte incompleto, no se guarda nada`);
    }
  }
}

export const byKey = <T>(key: (row: T) => string) => (a: T, b: T) => key(a).localeCompare(key(b));

export function extractPropertyQuota(quota: Ga4PropertyQuotaSnapshot | null | undefined): Ga4PropertyQuotaSnapshot | undefined {
  if (!quota) return undefined;
  return {
    tokensPerDay: quota.tokensPerDay ?? null,
    tokensPerHour: quota.tokensPerHour ?? null,
    tokensPerProjectPerHour: quota.tokensPerProjectPerHour ?? null,
  };
}

/** Convierte `samplingMetadatas[]` (D3) en un lookup por `dateHour` → `'approx'`/`'partial'` — ausente de este mapa = `'exact'`. GA4 no ata el sampling a un `dateHour` puntual (es por date range completo), así que si aparece se aplica a TODAS las filas de la respuesta. */
export function dataStateFromReport(hasSamplingMetadata: boolean): 'exact' | 'approx' {
  return hasSamplingMetadata ? 'approx' : 'exact';
}
