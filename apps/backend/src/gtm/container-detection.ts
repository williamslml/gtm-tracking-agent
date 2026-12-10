/**
 * Sugerencia de rol y alcance para los contenedores de un sitio (ver
 * container-roles.ts). SOLO sugiere: nunca guarda un rol ni toca GTM más allá
 * de leer. Dos fuentes:
 *
 * 1. Qué `GTM-XXXX` cargan en cada página (browser/container-scan.ts).
 * 2. Para los contenedores conectados a la organización, su contenido (versión
 *    publicada y workspace activo, solo lectura con el cliente del agente):
 *    Custom HTML que arma eventos (dataLayer.push, `window.tracker`, el SDK)
 *    apunta a constructor; tags de plataforma (GA4, Meta, Ads y similares)
 *    apuntan a tracking.
 *
 * La persona agrega a GTM Tracking Agent solo lo que GTM Tracking Agent debe gestionar (decisión del
 * usuario, 2026-12-05). Un contenedor o un ID de plataforma detectado que no
 * está agregado se muestra como información («Detectado en el sitio, no
 * gestionado por GTM Tracking Agent») y solo sirve para avisos, por ejemplo cuando el
 * mismo ID de destino puede recibir el mismo evento dos veces. Nunca se pide
 * conectarlo ni darle acceso.
 *
 * Alcance sugerido: dominio si carga en todas las páginas revisadas, rutas
 * (las páginas donde aparece) si no. Una persona tiene que confirmarlo.
 */
import { and, eq, isNull } from 'drizzle-orm';
import type { tagmanager_v2 } from 'googleapis';
import { db } from '../db/client.js';
import { gtmProperties } from '../db/schema.js';
import { getGtmClientForCredential, getProperty } from './client.js';
import { resolveAgentCredential } from './credentials.js';
import { TRACKING_SDK_INSTALL_MARKER } from './mappers.js';
import {
  builderConflict,
  listOrganizationContainerRoles,
  normalizeHost,
  type ContainerRole,
  type ContainerRoleRecord,
  type ContainerScope,
} from './container-roles.js';
import { scanGtmContainers, type ContainerScanPage } from '../browser/container-scan.js';
import { listOrganizationPlatformConnections } from './platform-consents.js';

export interface ContainerContentSignals {
  builderSignals: number;
  trackingSignals: number;
  reasons: string[];
}

export const NOT_MANAGED_LABEL = 'Detectado en el sitio, no gestionado por GTM Tracking Agent';

export interface ContainerSuggestion {
  containerPublicId: string;
  /** `true` si es una propiedad agregada a GTM Tracking Agent; si no, solo información. */
  managed: boolean;
  /** Propiedad conectada de la organización para ese contenedor, si la hay. */
  propertyAlias: string | null;
  /**
   * Roles sugeridos (no exclusivos): puede ser constructor, tracking o los
   * dos. Vacío si no está gestionado o no hay señales para decidir.
   */
  suggestedRoles: ContainerRole[];
  reasons: string[];
  scope: ContainerScope;
  /** Rutas revisadas donde cargó. */
  loadsOn: string[];
  /** Solo con tracking: constructores sugeridos que cargan en las mismas páginas (puede ser él mismo). */
  receivesFrom: string[];
  currentRoles: ContainerRole[];
  currentRoleConfirmed: boolean;
}

/** Un ID de destino (G-XXXX, píxel, proyecto de Clarity) visto en el sitio. */
export interface DetectedPlatform {
  platform: string;
  platformId: string;
  /** Rutas revisadas donde recibió hits. */
  loadsOn: string[];
  /** Alcance sugerido si se agrega como conexión: dominio si salió en todas las páginas, rutas si no. */
  scope: ContainerScope;
  /** Propiedades de GTM Tracking Agent que ya tienen una conexión con ese ID; vacío = no gestionado. */
  managedBy: string[];
}

export interface ContainerDetectionResult {
  pages: ContainerScanPage[];
  containers: ContainerSuggestion[];
  platforms: DetectedPlatform[];
  warnings: string[];
}

const VENDOR_SNIPPET = /fbq\(|gtag\(|ttq\.|uetq|clarity|lintrk|_linkedin_partner_id|twq\(|snaptr\(|pintrk\(/;
const EVENT_BUILDER_SNIPPET = /dataLayer\.push|window\.tracker|tracker\.registerEvent/;

/** Señales de constructor y de tracking en los tags de un contenedor. */
export function classifyContainerContent(tags: tagmanager_v2.Schema$Tag[]): ContainerContentSignals {
  let builderSignals = 0;
  let trackingSignals = 0;
  let sdk = false;
  const platformTypes = new Set<string>();
  for (const tag of tags) {
    if (tag.type === 'html') {
      const html = tag.parameter?.find((param) => param.key === 'html')?.value ?? '';
      if (html.includes(TRACKING_SDK_INSTALL_MARKER)) {
        sdk = true;
        builderSignals++;
      } else if (EVENT_BUILDER_SNIPPET.test(html)) {
        builderSignals++;
      } else if (VENDOR_SNIPPET.test(html)) {
        trackingSignals++;
      }
      continue;
    }
    if (tag.type) {
      trackingSignals++;
      platformTypes.add(tag.type);
    }
  }
  const reasons: string[] = [];
  if (sdk) reasons.push('Tiene el SDK de tracking instalado.');
  if (builderSignals - (sdk ? 1 : 0) > 0) reasons.push(`${builderSignals - (sdk ? 1 : 0)} tag(s) Custom HTML que arman eventos.`);
  if (trackingSignals > 0) reasons.push(`${trackingSignals} tag(s) de plataformas (${[...platformTypes].slice(0, 5).join(', ') || 'Custom HTML de proveedores'}).`);
  if (builderSignals === 0 && trackingSignals === 0) reasons.push('No tiene tags que indiquen qué hace.');
  return { builderSignals, trackingSignals, reasons };
}

/** Lectura por defecto: versión publicada + workspace activo, sin escribir nada. */
async function readContainerTags(alias: string): Promise<tagmanager_v2.Schema$Tag[]> {
  const property = await getProperty(alias);
  const client = getGtmClientForCredential(await resolveAgentCredential(alias));
  const live = await client.getLiveVersion(property).catch(() => null);
  const workspace = property.activeWorkspaceId
    ? await client.listTags(property, property.activeWorkspaceId).catch(() => [])
    : [];
  const byId = new Map<string, tagmanager_v2.Schema$Tag>();
  for (const tag of [...(live?.tag ?? []), ...workspace]) byId.set(tag.tagId ?? `${byId.size}`, tag);
  return [...byId.values()];
}

export interface DetectionDeps {
  scan?: typeof scanGtmContainers;
  readTags?: (alias: string) => Promise<tagmanager_v2.Schema$Tag[]>;
}

function scopeFor(loadsOn: string[], okPaths: string[], host: string | null): ContainerScope {
  const everywhere = okPaths.length > 0 && okPaths.every((path) => loadsOn.includes(path));
  return everywhere ? { type: 'domain', host, routes: [] } : { type: 'routes', host, routes: [...loadsOn].sort() };
}

export async function detectContainerRoles(
  organizationId: string,
  urls: string[],
  deps: DetectionDeps = {}
): Promise<ContainerDetectionResult> {
  const pages = await (deps.scan ?? scanGtmContainers)(urls, { discoverLinks: urls.length === 1 ? 3 : 0 });
  const readTags = deps.readTags ?? readContainerTags;
  const okPages = pages.filter((page) => !page.error);
  const okPaths = okPages.map((page) => page.path);
  const host = normalizeHost(urls[0]);
  const warnings: string[] = pages
    .filter((page) => page.error)
    .map((page) => `No se pudo revisar ${page.url}: ${page.error}`);

  const properties = await db
    .select({ alias: gtmProperties.alias, containerPublicId: gtmProperties.containerPublicId })
    .from(gtmProperties)
    .where(and(eq(gtmProperties.organizationId, organizationId), isNull(gtmProperties.disconnectedAt)));
  const roles = await listOrganizationContainerRoles(organizationId);
  const roleByAlias = new Map(roles.map((record) => [record.propertyAlias, record]));

  const ids = [...new Set(okPages.flatMap((page) => page.containerIds))].sort();
  const alone = ids.length === 1;

  const drafts = await Promise.all(
    ids.map(async (id) => {
      const loadsOn = okPages.filter((page) => page.containerIds.includes(id)).map((page) => page.path);
      const property = properties.find((candidate) => candidate.containerPublicId?.toUpperCase() === id);
      const current = property ? roleByAlias.get(property.alias) : undefined;
      if (!property) {
        return { id, loadsOn, alias: null, signals: null as ContainerContentSignals | null, current };
      }
      let signals: ContainerContentSignals;
      try {
        signals = classifyContainerContent(await readTags(property.alias));
      } catch {
        signals = { builderSignals: 0, trackingSignals: 0, reasons: ['No se pudo leer el contenedor.'] };
      }
      return { id, loadsOn, alias: property.alias, signals, current };
    })
  );

  const containers: ContainerSuggestion[] = drafts.map((draft) => {
    const scope = scopeFor(draft.loadsOn, okPaths, host);
    const base = {
      containerPublicId: draft.id,
      managed: draft.alias !== null,
      propertyAlias: draft.alias,
      scope,
      loadsOn: draft.loadsOn,
      receivesFrom: [] as string[],
      currentRoles: draft.current?.roles ?? [],
      currentRoleConfirmed: draft.current?.confirmed ?? false,
    };
    if (!draft.signals) {
      return { ...base, suggestedRoles: [], reasons: [`${NOT_MANAGED_LABEL}.`] };
    }
    const { builderSignals, trackingSignals, reasons } = draft.signals;
    const suggestedRoles: ContainerRole[] = [];
    // El único contenedor del sitio arma los eventos sí o sí (y también los
    // envía si tiene tags de plataformas).
    if (builderSignals > 0 || alone) suggestedRoles.push('builder');
    if (trackingSignals > 0) suggestedRoles.push('tracking');
    return { ...base, suggestedRoles, reasons: alone ? ['Es el único contenedor del sitio.', ...reasons] : reasons };
  });

  for (const container of containers) {
    if (!container.suggestedRoles.includes('tracking')) continue;
    container.receivesFrom = containers
      .filter(
        (other) =>
          other.suggestedRoles.includes('builder') &&
          other.propertyAlias &&
          other.loadsOn.some((path) => container.loadsOn.includes(path))
      )
      .map((other) => other.propertyAlias!)
      .sort();
  }

  const asRecord = (container: ContainerSuggestion): ContainerRoleRecord => ({
    propertyAlias: container.propertyAlias ?? container.containerPublicId,
    roles: container.suggestedRoles,
    confirmed: true,
    confirmedAt: null,
    confirmedBy: null,
    scope: container.scope,
    receivesFrom: [],
  });
  const builders = containers.filter((container) => container.suggestedRoles.includes('builder'));
  for (let i = 0; i < builders.length; i++) {
    for (let j = i + 1; j < builders.length; j++) {
      const reason = builderConflict(asRecord(builders[i]!), asRecord(builders[j]!));
      if (reason) warnings.push(`Revisa la sugerencia: ${reason}`);
    }
  }
  // Plataformas: qué IDs de destino salieron y en qué rutas.
  const connections = await listOrganizationPlatformConnections(organizationId);
  const platformKeys = new Map<string, { platform: string; platformId: string }>();
  for (const page of okPages) {
    for (const item of page.platforms ?? []) platformKeys.set(`${item.platform}:${item.id}`, { platform: item.platform, platformId: item.id });
  }
  const platforms: DetectedPlatform[] = [...platformKeys.values()].map(({ platform, platformId }) => {
    const loadsOn = okPages
      .filter((page) => (page.platforms ?? []).some((item) => item.platform === platform && item.id === platformId))
      .map((page) => page.path);
    const managedBy = [
      ...new Set(
        connections
          .filter((connection) => connection.platform === platform && connection.platformId === platformId)
          .map((connection) => connection.propertyAlias)
      ),
    ].sort();
    return { platform, platformId, loadsOn, scope: scopeFor(loadsOn, okPaths, host), managedBy };
  });

  // Único aviso de envío: el MISMO ID puede recibir el mismo evento dos veces.
  // Mandar a varios destinos distintos es normal y no se avisa.
  for (const detected of platforms.filter((item) => item.managedBy.length > 0)) {
    const managedAliases = new Set(detected.managedBy);
    for (const path of detected.loadsOn) {
      const page = okPages.find((candidate) => candidate.path === path)!;
      const loaded = containers.filter((container) => page.containerIds.includes(container.containerPublicId));
      const others = loaded.filter((container) => !container.propertyAlias || !managedAliases.has(container.propertyAlias));
      const unmanaged = others.filter((container) => !container.managed).map((container) => container.containerPublicId);
      if (unmanaged.length > 0) {
        warnings.push(
          `En ${path} también carga ${unmanaged.join(', ')}, que GTM Tracking Agent no gestiona. Si también envía a ${detected.platformId}, el mismo evento puede contarse dos veces.`
        );
      }
      const managedHere = loaded.filter((container) => container.propertyAlias && managedAliases.has(container.propertyAlias));
      if (managedHere.length > 1) {
        warnings.push(
          `En ${path}, ${managedHere.map((container) => container.propertyAlias).join(' y ')} envían a ${detected.platformId}. Si los dos envían el mismo evento, se cuenta dos veces.`
        );
      }
    }
  }

  if (okPages.length > 0 && ids.length === 0) warnings.push('No cargó ningún contenedor de Tag Manager en las páginas revisadas.');
  for (const property of properties) {
    const record = roleByAlias.get(property.alias);
    if (record?.scope.host !== host || !property.containerPublicId) continue;
    if (!ids.includes(property.containerPublicId.toUpperCase())) {
      warnings.push(`${property.alias} (${property.containerPublicId}) no cargó en ninguna de las páginas revisadas.`);
    }
  }

  return { pages, containers, platforms, warnings: [...new Set(warnings)] };
}
