/**
 * CRUD del mapeo GA4↔GTM (Fase 1) — vinculación
 * 1:1 con el alias GTM (ancla 8 del plan). Escritura exclusiva `editor`+
 * sobre el alias (gate en `ga4/routes.ts`, `authorize()`), mismo criterio
 * que `base-url`/`description` (`gtm/routes.ts`): config operativa de la
 * propiedad, no algo que exija ser admin de organización.
 */
import { and, eq, inArray, ne } from 'drizzle-orm';
import { db } from '../db/client.js';
import { ga4PropertyMappings } from '../db/schema.js';
import { AppError } from '../lib/errors.js';
import { getProperty, getGtmClientForCredential, type GtmPropertyRecord } from '../gtm/client.js';
import { resolveAgentCredential } from '../gtm/credentials.js';
import { getGa4Client, findWebMeasurementId } from './client.js';

export type Ga4MappingState = 'active' | 'warning' | 'disconnected';

export interface Ga4PropertyMapping {
  propertyAlias: string;
  organizationId: string;
  ga4PropertyId: string;
  measurementId: string;
  timezone: string;
  isDefault: boolean;
  state: Ga4MappingState;
  lastCollectedAt: Date | null;
  lastCensusAt: Date | null;
  lastPropertyQuota: Ga4PropertyQuotaSnapshot | null;
  /** Corridas del collector fallidas seguidas; vuelve a 0 al recolectar o al revalidar el mapeo. */
  consecutiveFailures: number;
  createdAt: Date;
  updatedAt: Date;
}

// Tipo API real del tag "GA4 Configuration" (nombre de UI) = `gaawc`; un
// Google tag (gtag) también puede portar la config de destino, tipo
// `gtag_config` — ambos son orígenes válidos del `measurementId` a comparar.
const GA4_CONFIG_TAG_TYPES = new Set(['gaawc', 'gtag_config']);

function toMapping(row: typeof ga4PropertyMappings.$inferSelect): Ga4PropertyMapping {
  return {
    propertyAlias: row.propertyAlias,
    organizationId: row.organizationId,
    ga4PropertyId: row.ga4PropertyId,
    measurementId: row.measurementId,
    timezone: row.timezone,
    isDefault: row.isDefault,
    state: row.state,
    lastCollectedAt: row.lastCollectedAt,
    lastCensusAt: row.lastCensusAt,
    lastPropertyQuota: (row.lastPropertyQuota as Ga4PropertyQuotaSnapshot | null) ?? null,
    consecutiveFailures: row.consecutiveFailures,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/**
 * Ancla 8 del plan: lee el tag GA4 Configuration (o Google tag) del
 * contenedor GTM de esta propiedad y compara su `measurementId` contra el de
 * la propiedad GA4 mapeada. Cualquier falla leyendo GTM (permiso, red,
 * workspace sin tags, contenedor todavía sin ningún tag GA4) degrada a
 * `warning` — nunca bloquea el alta/edición del mapeo ni lanza.
 */
async function crossCheckMeasurementId(property: GtmPropertyRecord, measurementId: string): Promise<Ga4MappingState> {
  if (!property.activeWorkspaceId) return 'warning';
  try {
    const credential = await resolveAgentCredential(property.alias);
    const client = getGtmClientForCredential(credential);
    const tags = await client.listTags(property, property.activeWorkspaceId);
    const configTag = tags.find((tag) => tag.type && GA4_CONFIG_TAG_TYPES.has(tag.type));
    const tagMeasurementId = configTag?.parameter?.find((parameter) => parameter.key === 'measurementId')?.value;
    return tagMeasurementId === measurementId ? 'active' : 'warning';
  } catch {
    return 'warning';
  }
}

/**
 * Discovery de una propiedad GA4 puntual: `properties.get` (reporting time
 * zone) + `properties.dataStreams.list` (measurementId del stream web) — ver
 * 9.1 del plan. Lanza si la SA no puede leer la propiedad (todavía no se le
 * dio acceso en GA4 Admin) o si no tiene ningún data stream
 * web: sin eso no hay nada que mapear.
 */
async function discoverGa4Property(ga4PropertyId: string): Promise<{ measurementId: string; timezone: string }> {
  const client = getGa4Client();
  const [property, streams] = await Promise.all([
    client.getProperty(ga4PropertyId),
    client.supportsDataStreams === false ? null : client.listDataStreams(ga4PropertyId),
  ]);
  // La conexión de escritorio no informa el id de medición: el vínculo queda
  // sin comprobar contra Tag Manager (estado `warning`).
  const measurementId = streams === null ? '' : findWebMeasurementId(streams);
  if (measurementId === null) {
    throw new AppError(
      'VALIDATION_ERROR',
      `La propiedad de GA4 "${ga4PropertyId}" no tiene ningún flujo de datos web.`
    );
  }
  if (!property.timeZone) {
    throw new AppError('GA4_API_ERROR', `La propiedad de GA4 "${ga4PropertyId}" no informó su zona horaria.`);
  }
  return { measurementId, timezone: property.timeZone };
}

export async function getGa4PropertyMapping(propertyAlias: string): Promise<Ga4PropertyMapping | null> {
  const [row] = await db
    .select()
    .from(ga4PropertyMappings)
    .where(eq(ga4PropertyMappings.propertyAlias, propertyAlias));
  return row ? toMapping(row) : null;
}

async function getGa4PropertyMappingOrThrow(organizationId: string, propertyAlias: string): Promise<Ga4PropertyMapping> {
  const [row] = await db
    .select()
    .from(ga4PropertyMappings)
    .where(
      and(eq(ga4PropertyMappings.propertyAlias, propertyAlias), eq(ga4PropertyMappings.organizationId, organizationId))
    );
  if (!row) throw new AppError('GA4_NOT_FOUND', `"${propertyAlias}" todavía no tiene una propiedad de GA4 conectada.`);
  return toMapping(row);
}

export async function createGa4PropertyMapping(
  organizationId: string,
  propertyAlias: string,
  input: { ga4PropertyId: string }
): Promise<Ga4PropertyMapping> {
  const existing = await getGa4PropertyMapping(propertyAlias);
  if (existing) {
    throw new AppError(
      'VALIDATION_ERROR',
      `"${propertyAlias}" ya tiene una propiedad de GA4 conectada. Cámbiala en vez de conectar otra.`
    );
  }
  const property = await getProperty(propertyAlias);
  const { measurementId, timezone } = await discoverGa4Property(input.ga4PropertyId);
  const state = await crossCheckMeasurementId(property, measurementId);
  const now = new Date();
  const [row] = await db
    .insert(ga4PropertyMappings)
    .values({
      propertyAlias,
      organizationId,
      ga4PropertyId: input.ga4PropertyId,
      measurementId,
      timezone,
      isDefault: true,
      state,
      createdAt: now,
    })
    .returning();
  return toMapping(row!);
}

export async function updateGa4PropertyMapping(
  organizationId: string,
  propertyAlias: string,
  input: { ga4PropertyId: string }
): Promise<Ga4PropertyMapping> {
  await getGa4PropertyMappingOrThrow(organizationId, propertyAlias);
  const property = await getProperty(propertyAlias);
  const { measurementId, timezone } = await discoverGa4Property(input.ga4PropertyId);
  const state = await crossCheckMeasurementId(property, measurementId);
  const [row] = await db
    .update(ga4PropertyMappings)
    .set({ ga4PropertyId: input.ga4PropertyId, measurementId, timezone, state, consecutiveFailures: 0 })
    .where(
      and(eq(ga4PropertyMappings.propertyAlias, propertyAlias), eq(ga4PropertyMappings.organizationId, organizationId))
    )
    .returning();
  return toMapping(row!);
}

export async function deleteGa4PropertyMapping(organizationId: string, propertyAlias: string): Promise<void> {
  await getGa4PropertyMappingOrThrow(organizationId, propertyAlias);
  await db
    .delete(ga4PropertyMappings)
    .where(
      and(eq(ga4PropertyMappings.propertyAlias, propertyAlias), eq(ga4PropertyMappings.organizationId, organizationId))
    );
}

/**
 * Revalida solo el cross-check (ancla 8/D12) sin repetir el discovery
 * completo del lado GA4 — reusa el `measurementId` ya guardado y vuelve a
 * leer el tag GTM actual. Usada por el botón manual "Probar conexión" Y por
 * el collector de Fase 2 (junto al census semanal, D12) — un solo lugar
 * para esta lógica.
 */
export async function revalidateGa4PropertyMapping(propertyAlias: string): Promise<Ga4PropertyMapping> {
  const mapping = await getGa4PropertyMapping(propertyAlias);
  if (!mapping) throw new AppError('GA4_NOT_FOUND', `"${propertyAlias}" todavía no tiene una propiedad de GA4 conectada.`);
  const property = await getProperty(propertyAlias);
  const state = await crossCheckMeasurementId(property, mapping.measurementId);
  const [row] = await db
    .update(ga4PropertyMappings)
    .set({ state, consecutiveFailures: 0 })
    .where(eq(ga4PropertyMappings.propertyAlias, propertyAlias))
    .returning();
  return toMapping(row!);
}

/**
 * Todos los mapeos con `state != 'disconnected'` — el universo que recorre
 * el collector de Fase 2 en cada corrida (un `state='disconnected'` es una
 * propiedad con el pipeline roto: el collector la salta hasta que alguien
 * la revalide manualmente o el cross-check vuelva a encontrar el tag).
 */
export async function listActiveGa4PropertyMappings(): Promise<Ga4PropertyMapping[]> {
  const rows = await db.select().from(ga4PropertyMappings).where(ne(ga4PropertyMappings.state, 'disconnected'));
  return rows.map(toMapping);
}

/**
 * Batch de mapeos por alias (sin filtrar por `state`, a diferencia de
 * `listActiveGa4PropertyMappings`) — usada por la vista cross-propiedad de
 * Fase 3 (`GET /api/ga4/health`) sobre el set ya acotado por
 * `listAccessibleProperties`, para no hacer una query por alias.
 */
export async function listGa4PropertyMappingsForAliases(propertyAliases: string[]): Promise<Ga4PropertyMapping[]> {
  if (propertyAliases.length === 0) return [];
  const rows = await db
    .select()
    .from(ga4PropertyMappings)
    .where(inArray(ga4PropertyMappings.propertyAlias, propertyAliases));
  return rows.map(toMapping);
}

/** Snapshot de `PropertyQuota` que devolvió la última `runReport` (D2/D8) — el collector la lee para el pre-check de cuota sin gastar un request nuevo. */
export interface Ga4PropertyQuotaSnapshot {
  tokensPerDay?: { consumed?: number | null; remaining?: number | null } | null;
  tokensPerHour?: { consumed?: number | null; remaining?: number | null } | null;
  tokensPerProjectPerHour?: { consumed?: number | null; remaining?: number | null } | null;
}

/** Actualiza el estado operativo del collector para una propiedad (Fase 2) — nunca toca `state` (eso es del cross-check, ancla 8), salvo que se pase explícitamente. */
export async function updateGa4CollectorState(
  propertyAlias: string,
  update: {
    lastCollectedAt?: Date;
    lastCensusAt?: Date;
    lastPropertyQuota?: Ga4PropertyQuotaSnapshot;
    state?: Ga4MappingState;
    consecutiveFailures?: number;
  }
): Promise<void> {
  await db.update(ga4PropertyMappings).set(update).where(eq(ga4PropertyMappings.propertyAlias, propertyAlias));
}
