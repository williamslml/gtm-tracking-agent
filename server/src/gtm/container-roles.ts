/**
 * Roles y alcance de cada contenedor del sitio. Un sitio puede tener hasta 4 contenedores, por dominio,
 * subdominio o rutas. Los roles NO son exclusivos: una propiedad puede ser
 *
 * - `builder` (constructor): arma los eventos (Custom HTML, EventConfig del SDK o triggers nativos) y los
 *   empuja al dataLayer;
 * - `tracking` (distribuidor): escucha esos eventos y los manda a GA4, Meta o Ads; recibe de uno o más
 *   constructores (`receivesFrom`), que puede ser ella misma;
 * - las dos cosas a la vez; o ninguna (no gestionada, con el rol confirmado pero sin roles).
 *
 * Sin confirmación de una persona no tiene roles y el SDK no se instala.
 *
 * Alcance: `domain` (el dominio y todos sus subdominios), `subdomain` (un subdominio,
 * `shop.tusitio.com`, o todos con `*.tusitio.com`) o `routes` (un host y patrones de ruta). Gana el más
 * específico: rutas sobre subdominio sobre dominio. En una misma ruta hay a lo sumo un constructor: dos
 * con el mismo tipo de alcance que se pisan son un conflicto y no se guardan. Las conexiones de
 * plataformas usan el mismo modelo de alcance (platform-consents.ts).
 */
import { createHash } from 'node:crypto';
import { AppError } from '../lib/errors.js';
import { findPropertyNote, listPropertyNotes, savePropertyNote, type PropertyNote } from '../store/properties.js';
import { propertyState, readState, updatePropertyState } from '../store/state.js';
import { allowsTaggingStyle, type TaggingStyle } from './tagging-style.js';

export type ContainerRole = 'builder' | 'tracking';

export type ScopeType = 'domain' | 'subdomain' | 'routes';

export interface ContainerScope {
  type: ScopeType;
  /**
   * Host sin protocolo (`sitio.com`); con `subdomain` puede ser un patrón
   * `*.sitio.com`. `null` si la propiedad no tiene dominio.
   */
  host: string | null;
  /** Solo con `type: 'routes'`: patrones `/checkout` (exacta) o `/cuenta/*` (la ruta y todo lo que cuelga). */
  routes: string[];
}

export interface ContainerRoleRecord {
  propertyAlias: string;
  /** Roles confirmados (vacío si no está confirmado, o si está confirmado como no gestionado). */
  roles: ContainerRole[];
  confirmed: boolean;
  confirmedAt: string | null;
  confirmedBy: string | null;
  scope: ContainerScope;
  /** Solo con `tracking`: constructores de los que recibe eventos (puede incluirse a sí misma). */
  receivesFrom: string[];
}

export interface ContainerRoleInput {
  /** `null` borra la confirmación; `[]` la confirma como no gestionada. */
  roles: ContainerRole[] | null;
  scope?: { type: ScopeType; host?: string | null; routes?: string[] };
  receivesFrom?: string[];
}

const isBuilder = (record: ContainerRoleRecord): boolean => record.confirmed && record.roles.includes('builder');
const isTracking = (record: ContainerRoleRecord): boolean => record.confirmed && record.roles.includes('tracking');

/**
 * ¿Esta propiedad lleva el SDK de tracking? Punto único de decisión: un
 * constructor confirmado (aunque también sea de tracking) que admite el
 * estilo de etiquetado `sdk` (gtm/tagging-style.ts). Un constructor solo
 * nativo no lo lleva.
 */
export function needsTrackingSdk(
  record: ContainerRoleRecord,
  property: { taggingStyles?: readonly TaggingStyle[] | null }
): boolean {
  return isBuilder(record) && allowsTaggingStyle(property, 'sdk');
}

/** `https://www.Sitio.com/x` → `sitio.com`. Acepta un host suelto. `null` si no se puede leer. */
export function normalizeHost(value: string | null | undefined): string | null {
  const raw = value?.trim();
  if (!raw) return null;
  try {
    const host = new URL(raw.includes('://') ? raw : `https://${raw}`).hostname.toLowerCase();
    return host.replace(/^www\./, '') || null;
  } catch {
    return null;
  }
}

/** Host o patrón `*.sitio.com` (solo para subdominios). */
function normalizeHostPattern(value: string | null | undefined): string | null {
  const raw = value?.trim().toLowerCase();
  if (!raw) return null;
  if (raw.startsWith('*.')) {
    const base = normalizeHost(raw.slice(2));
    return base ? `*.${base}` : null;
  }
  return normalizeHost(raw);
}

/** ¿El host (de una URL) cae dentro del alcance? Sin host conocido, cualquiera. */
function hostInScope(scope: ContainerScope, hostname: string): boolean {
  const host = normalizeHost(hostname);
  if (!scope.host) return true;
  if (!host) return false;
  if (scope.type === 'domain') return host === scope.host || host.endsWith(`.${scope.host}`);
  if (scope.type === 'subdomain' && scope.host.startsWith('*.')) {
    const base = scope.host.slice(2);
    return host !== base && host.endsWith(`.${base}`);
  }
  return host === scope.host;
}

/** ¿Hay algún host que cubran los dos alcances de subdominio? */
function subdomainsOverlap(a: string, b: string): boolean {
  if (a === b) return true;
  const covers = (pattern: string, host: string) =>
    pattern.startsWith('*.') && host !== pattern.slice(2) && host.endsWith(`.${pattern.slice(2)}`);
  if (a.startsWith('*.') && b.startsWith('*.')) {
    const [ba, bb] = [a.slice(2), b.slice(2)];
    return ba === bb || ba.endsWith(`.${bb}`) || bb.endsWith(`.${ba}`);
  }
  return covers(a, b) || covers(b, a);
}

/**
 * ¿Los dos alcances, del MISMO tipo, se pisan en alguna URL? (Tipos distintos
 * conviven: gana el más específico.)
 */
function sameTypeScopesOverlap(a: ContainerScope, b: ContainerScope): boolean {
  if (a.type !== b.type) return false;
  if (a.type === 'domain') return a.host === b.host;
  if (a.type === 'subdomain') return !a.host || !b.host || subdomainsOverlap(a.host, b.host);
  if (a.host !== b.host) return false;
  return a.routes.some((routeA) => b.routes.some((routeB) => routePatternsOverlap(routeA, routeB)));
}

/** Hosts que cubre un alcance: el host base, si incluye el host exacto y si incluye sus subdominios. */
function hostCoverage(scope: ContainerScope): { base: string; apex: boolean; subs: boolean } | null {
  if (!scope.host) return null;
  if (scope.type === 'domain') return { base: scope.host, apex: true, subs: true };
  if (scope.host.startsWith('*.')) return { base: scope.host.slice(2), apex: false, subs: true };
  return { base: scope.host, apex: true, subs: false };
}

/** ¿Hay alguna URL que cubran los dos alcances, sean del tipo que sean? */
export function scopesIntersect(a: ContainerScope, b: ContainerScope): boolean {
  const ha = hostCoverage(a);
  const hb = hostCoverage(b);
  if (ha && hb) {
    const hostsMeet =
      ha.base === hb.base
        ? (ha.apex && hb.apex) || (ha.subs && hb.subs)
        : ha.base.endsWith(`.${hb.base}`)
          ? hb.subs
          : hb.base.endsWith(`.${ha.base}`)
            ? ha.subs
            : false;
    if (!hostsMeet) return false;
  }
  if (a.type !== 'routes' || b.type !== 'routes') return true;
  return a.routes.some((routeA) => b.routes.some((routeB) => routePatternsOverlap(routeA, routeB)));
}

/** Patrón canónico: con `/` inicial, sin `/` final (salvo la raíz) y `/*` como único comodín, al final. */
export function normalizeRoutePattern(pattern: string): string {
  let value = pattern.trim();
  if (!value) throw new AppError('VALIDATION_ERROR', 'Hay una ruta vacía en el alcance.');
  try {
    if (value.includes('://')) value = new URL(value).pathname;
  } catch {
    throw new AppError('VALIDATION_ERROR', `La ruta "${pattern}" no es válida.`);
  }
  value = value.split(/[?#]/)[0] ?? '';
  if (!value.startsWith('/')) value = `/${value}`;
  const wildcard = value.endsWith('/*');
  let base = wildcard ? value.slice(0, -2) : value;
  if (base.includes('*')) {
    throw new AppError(
      'VALIDATION_ERROR',
      `La ruta "${pattern}" solo admite el comodín al final, por ejemplo /cuenta/*.`
    );
  }
  base = base.replace(/\/+$/, '');
  if (wildcard) return `${base}/*`;
  return base || '/';
}

function patternParts(pattern: string): { base: string; wildcard: boolean } {
  return pattern.endsWith('/*') ? { base: pattern.slice(0, -2), wildcard: true } : { base: pattern, wildcard: false };
}

function normalizePath(path: string): string {
  const clean = (path.split(/[?#]/)[0] ?? '/').replace(/\/+$/, '');
  return clean || '/';
}

/** ¿El patrón cubre la ruta? `/cuenta/*` cubre `/cuenta` y `/cuenta/datos`; `/checkout` solo `/checkout`. */
export function routePatternMatches(pattern: string, path: string): boolean {
  const { base, wildcard } = patternParts(pattern);
  const target = normalizePath(path);
  if (!wildcard) return target === (base || '/');
  if (!base) return true;
  return target === base || target.startsWith(`${base}/`);
}

/** ¿Hay alguna ruta que cubran los dos patrones? */
export function routePatternsOverlap(a: string, b: string): boolean {
  const pa = patternParts(a);
  const pb = patternParts(b);
  if (!pa.wildcard && !pb.wildcard) return (pa.base || '/') === (pb.base || '/');
  if (pa.wildcard && !pb.wildcard) return routePatternMatches(a, pb.base || '/');
  if (!pa.wildcard && pb.wildcard) return routePatternMatches(b, pa.base || '/');
  return routePatternMatches(a, pb.base || '/') || routePatternMatches(b, pa.base || '/');
}

/** ¿La URL cae dentro del alcance? Sin host conocido se compara solo la ruta. */
export function isUrlInScope(scope: ContainerScope, url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (!hostInScope(scope, parsed.hostname)) return false;
  if (scope.type !== 'routes') return true;
  return scope.routes.some((pattern) => routePatternMatches(pattern, parsed.pathname));
}

/** Texto corto del alcance para avisos: «todo sitio.com», «el subdominio shop.sitio.com», «/checkout en sitio.com». */
export function describeScopeText(scope: ContainerScope): string {
  const host = scope.host ?? 'el sitio';
  if (scope.type === 'routes') return `${scope.routes.join(', ')} en ${host}`;
  if (scope.type === 'subdomain') return `el subdominio ${host}`;
  return `todo ${host}`;
}

/** Motivo del conflicto entre dos constructores, o `null` si pueden convivir. */
export function builderConflict(a: ContainerRoleRecord, b: ContainerRoleRecord): string | null {
  // Tipos distintos no chocan: gana el más específico.
  if (!sameTypeScopesOverlap(a.scope, b.scope)) return null;
  const where = a.scope.host ?? 'el mismo sitio';
  if (a.scope.type === 'domain') {
    return `${a.propertyAlias} y ${b.propertyAlias} son constructores de todo ${where}. Deja uno solo para el dominio o limita el otro a un subdominio o a rutas.`;
  }
  if (a.scope.type === 'subdomain') {
    return `${a.propertyAlias} (${a.scope.host}) y ${b.propertyAlias} (${b.scope.host}) son constructores del mismo subdominio. En cada subdominio puede haber un solo constructor.`;
  }
  for (const routeA of a.scope.routes) {
    for (const routeB of b.scope.routes) {
      if (routePatternsOverlap(routeA, routeB)) {
        return `${a.propertyAlias} (${routeA}) y ${b.propertyAlias} (${routeB}) son constructores de la misma ruta en ${where}. En cada ruta puede haber un solo constructor.`;
      }
    }
  }
  return null;
}

/** Todos los conflictos entre constructores confirmados de la lista. */
export function findBuilderConflicts(records: ContainerRoleRecord[]): string[] {
  const builders = records.filter(isBuilder);
  const conflicts: string[] = [];
  for (let i = 0; i < builders.length; i++) {
    for (let j = i + 1; j < builders.length; j++) {
      const reason = builderConflict(builders[i]!, builders[j]!);
      if (reason) conflicts.push(reason);
    }
  }
  return conflicts;
}

type RoleFields = Pick<
  PropertyNote,
  'accountId' | 'containerId' | 'roles' | 'scopeType' | 'scopeHost' | 'scopeRoutes' | 'receivesFrom'
>;

/** Lo que la persona confirmó. Si alguien edita la nota, la huella cambia y hay que confirmar otra vez. */
function rolesFingerprint(note: RoleFields): string {
  const content = [
    note.accountId,
    note.containerId,
    [...note.roles].sort(),
    note.scopeType,
    note.scopeHost,
    [...note.scopeRoutes].sort(),
    [...note.receivesFrom].sort(),
  ];
  return createHash('sha256').update(JSON.stringify(content)).digest('hex');
}

function toRecord(note: PropertyNote, state = readState()): ContainerRoleRecord {
  const confirmation = propertyState(note.alias, state).rolesConfirmed;
  const confirmed = confirmation?.fingerprint === rolesFingerprint(note);
  const roles: ContainerRole[] = confirmed ? [...note.roles].sort() : [];
  return {
    propertyAlias: note.alias,
    roles,
    confirmed,
    confirmedAt: confirmed ? confirmation!.at : null,
    confirmedBy: confirmed ? confirmation!.by : null,
    scope: {
      type: note.scopeType,
      host: note.scopeHost ?? normalizeHost(note.baseUrl),
      routes: note.scopeType === 'routes' ? note.scopeRoutes : [],
    },
    receivesFrom: roles.includes('tracking') ? [...note.receivesFrom].sort() : [],
  };
}

function noteOrThrow(alias: string): PropertyNote {
  const note = findPropertyNote(alias);
  if (!note) throw new AppError('CONFIG_ERROR', `La propiedad "${alias}" no está registrada.`);
  return note;
}

export async function getContainerRole(alias: string): Promise<ContainerRoleRecord> {
  return toRecord(noteOrThrow(alias));
}

/** Roles de los contenedores conectados; con `client`, solo los de ese cliente. */
export async function listContainerRoles(client?: string): Promise<ContainerRoleRecord[]> {
  const state = readState();
  return listPropertyNotes()
    .filter((note) => !note.disconnected && (client === undefined || note.client === client))
    .map((note) => toRecord(note, state));
}

/** Valida y normaliza un alcance (compartido con las conexiones de plataformas). */
export function buildScope(
  input: { scope?: { type: ScopeType; host?: string | null; routes?: string[] } },
  fallbackHost: string | null
): ContainerScope {
  const type = input.scope?.type ?? 'domain';
  const host =
    input.scope?.host !== undefined
      ? type === 'subdomain'
        ? normalizeHostPattern(input.scope.host)
        : normalizeHost(input.scope.host)
      : fallbackHost;
  if (type === 'subdomain' && !host) {
    throw new AppError('VALIDATION_ERROR', 'Indica el subdominio, por ejemplo shop.tusitio.com o *.tusitio.com.');
  }
  if (host?.startsWith('*.') && type !== 'subdomain') {
    throw new AppError('VALIDATION_ERROR', 'El comodín *. solo vale para el alcance Subdominio.');
  }
  if (input.scope?.host && !host) {
    throw new AppError('VALIDATION_ERROR', `El dominio "${input.scope.host}" no es válido.`);
  }
  const routes = type === 'routes' ? [...new Set((input.scope?.routes ?? []).map(normalizeRoutePattern))].sort() : [];
  if (type === 'routes' && routes.length === 0) {
    throw new AppError('VALIDATION_ERROR', 'Indica al menos una ruta, por ejemplo /checkout o /cuenta/*.');
  }
  return { type, host, routes };
}

/**
 * Guarda los roles confirmados por una persona (`confirmedBy`). Valida el
 * alcance, las relaciones y que no queden dos constructores en la misma ruta.
 */
export async function setContainerRole(
  alias: string,
  input: ContainerRoleInput,
  confirmedBy: string,
  options: { skipConflictCheck?: boolean } = {}
): Promise<ContainerRoleRecord> {
  const planned = await planContainerRole(alias, input, options);
  await saveContainerRole(planned, confirmedBy);
  return getContainerRole(alias);
}

/**
 * Valida varios contenedores a la vez, cada uno frente a cómo quedarían los demás,
 * y devuelve cómo guardarlos. Si uno no es válido, no se guarda ninguno.
 */
export async function planContainerRoles(
  items: ReadonlyArray<{ alias: string; input: ContainerRoleInput }>,
  options: { skipConflictCheck?: boolean } = {}
) {
  const candidates = items.map(({ alias, input }) => {
    const current = toRecord(noteOrThrow(alias));
    const roles = [...new Set(input.roles ?? [])].sort() as ContainerRole[];
    return {
      ...current,
      roles,
      confirmed: input.roles !== null,
      scope: buildScope(input, current.scope.host),
      receivesFrom: input.receivesFrom ?? [],
    };
  });
  const planned: Array<Awaited<ReturnType<typeof planContainerRole>>> = [];
  for (const { alias, input } of items) planned.push(await planContainerRole(alias, input, options, candidates));
  return {
    /** Alcances ya normalizados, en el orden de `items`: es lo que se guarda y lo que se muestra. */
    scopes: planned.map((item) => item.scope),
    save: async (confirmedBy: string) => {
      for (const item of planned) await saveContainerRole(item, confirmedBy);
    },
  };
}

async function planContainerRole(
  alias: string,
  input: ContainerRoleInput,
  options: { skipConflictCheck?: boolean },
  pending: ContainerRoleRecord[] = []
) {
  const property = noteOrThrow(alias);
  const current = toRecord(property);
  const scope = buildScope(input, current.scope.host ?? normalizeHost(property.baseUrl));
  const confirmed = input.roles !== null;
  const roles = [...new Set(input.roles ?? [])].sort() as ContainerRole[];
  const builder = roles.includes('builder');
  const tracking = roles.includes('tracking');

  const receivesFrom = tracking ? [...new Set(input.receivesFrom ?? [])].sort() : [];
  if (!tracking && (input.receivesFrom ?? []).length > 0) {
    throw new AppError(
      'VALIDATION_ERROR',
      'Solo una propiedad con el rol distribuidor recibe eventos de un constructor.'
    );
  }

  const others = (await listContainerRoles(property.client))
    .map((record) => pending.find((item) => item.propertyAlias === record.propertyAlias) ?? record)
    .filter((record) => record.propertyAlias !== alias);

  for (const builderAlias of receivesFrom) {
    // Una propiedad que construye y envía recibe de sí misma.
    if (builderAlias === alias) {
      if (!builder)
        throw new AppError(
          'VALIDATION_ERROR',
          'Para recibir de sí misma, la propiedad también tiene que tener el rol constructor.'
        );
      continue;
    }
    const source = others.find((record) => record.propertyAlias === builderAlias);
    if (!source) {
      throw new AppError('VALIDATION_ERROR', `"${builderAlias}" no es una propiedad conectada de este cliente.`);
    }
    if (!isBuilder(source)) {
      throw new AppError('VALIDATION_ERROR', `"${builderAlias}" no tiene el rol constructor confirmado.`);
    }
  }

  if (builder && !options.skipConflictCheck) {
    const candidate: ContainerRoleRecord = { ...current, roles, confirmed: true, scope, receivesFrom };
    const conflicts = others
      .filter(isBuilder)
      .map((record) => builderConflict(candidate, record))
      .filter((reason): reason is string => reason !== null);
    if (conflicts.length > 0) {
      throw new AppError('VALIDATION_ERROR', conflicts.join(' '));
    }
  }

  return { alias, confirmed, roles, scope, receivesFrom, builder };
}

async function saveContainerRole(
  { alias, confirmed, roles, scope, receivesFrom, builder }: Awaited<ReturnType<typeof planContainerRole>>,
  confirmedBy: string
) {
  // Se lee de nuevo: guardar otro contenedor de la misma llamada pudo cambiar esta ficha.
  const property = noteOrThrow(alias);
  const saved: PropertyNote = {
    ...property,
    roles,
    scopeType: scope.type,
    scopeHost: scope.host,
    scopeRoutes: scope.routes,
    receivesFrom,
  };
  savePropertyNote(saved);
  updatePropertyState(alias, (state) => {
    state.rolesConfirmed = confirmed
      ? { fingerprint: rolesFingerprint(saved), by: confirmedBy, at: new Date().toISOString() }
      : null;
  });
  if (!builder) await removeAsSource(alias, property.client);
}

/** Cambia de quién recibe sin perder la confirmación de la persona, si la tenía. */
export function saveReceivesFrom(note: PropertyNote, receivesFrom: string[]): void {
  const wasConfirmed = toRecord(note).confirmed;
  const next = { ...note, receivesFrom };
  savePropertyNote(next);
  if (wasConfirmed) {
    updatePropertyState(note.alias, (state) => {
      if (state.rolesConfirmed) state.rolesConfirmed.fingerprint = rolesFingerprint(next);
    });
  }
}

/** Quien dejó de ser constructor ya no alimenta a otros. */
async function removeAsSource(alias: string, client: string): Promise<void> {
  for (const other of listPropertyNotes()) {
    if (other.client !== client || other.alias === alias || !other.receivesFrom.includes(alias)) continue;
    saveReceivesFrom(
      other,
      other.receivesFrom.filter((item) => item !== alias)
    );
  }
}

/**
 * Qué dicen los roles y los estilos sobre el SDK. `install`: lo lleva (`needsTrackingSdk`).
 * `native-only`: constructor confirmado que solo usa tags nativos. El resto nunca lo instala.
 */
export type SdkRoleGate = 'install' | 'tracking' | 'unmanaged' | 'not-confirmed' | 'native-only';

export async function getSdkRoleGate(alias: string): Promise<SdkRoleGate> {
  const record = await getContainerRole(alias);
  if (!record.confirmed) return 'not-confirmed';
  if (isBuilder(record)) {
    return needsTrackingSdk(record, noteOrThrow(alias)) ? 'install' : 'native-only';
  }
  if (isTracking(record)) return 'tracking';
  return 'unmanaged';
}
