/**
 * Archivo local con lo que el QA y los permisos necesitan y que ni GTM ni GA4
 * guardan. No va a Drive: ahí alguien podría cambiar «falló» por «aprobado» sin
 * querer. Si se pierde, se repiten las pruebas y se vuelven a dar los permisos.
 */
import type { TestEvidence } from '../qa/evidence-types.js';
import { dataPath } from '../lib/data-dir.js';
import { AppError } from '../lib/errors.js';
import type { EntityRef, QASpec, DiscoveryScreenshot, EntityType } from '../gtm/types.js';
import { readTextIfExists, withFileTurn, writeTextAtomic } from './atomic-file.js';

export type QaStatus = 'pending' | 'approved' | 'in_review' | 'paused' | 'manual_required';

export interface PendingItem {
  id: string;
  propertyAlias: string;
  workspaceId: string;
  entityType: EntityRef['entityType'];
  entityId: string;
  entityName: string;
  requestedAt: string;
  qaStatus: QaStatus;
  qaSpec: QASpec | null;
  lastQaResult: unknown;
  /** Huella del tag y su trigger cuando pasó el QA. Si cambian, el QA deja de valer. */
  approvedFingerprint: string | null;
  /** Huella de lo que se probó, haya pasado o no: una aprobación a mano vale solo para eso. */
  testedFingerprint: string | null;
  parameterDescriptions: Record<string, string> | null;
  rejectedAt: string | null;
  rejectedNote: string | null;
  reviewedAt: string | null;
  manualApprovalNote: string | null;
  manualApprovedBy: string | null;
  manualApprovedAt: string | null;
  discoveryScreenshot: DiscoveryScreenshot | null;
  /** Si el tag es la base de una plataforma. Falta en lo registrado antes de que se anotara. */
  isBase?: boolean;
  /** Requerimiento al que pertenece el cambio. */
  requirementId?: string;
  parameterValues?: Record<string, ParameterValues>;
  /** Lo que dejó la última prueba. */
  evidence?: TestEvidence[];
}

export interface ParameterValues {
  values: string[];
  coverage: 'all' | 'examples' | 'unconfirmed';
}

export interface ManagedEntity {
  gtmEntityId: string;
  propertyAlias: string;
  entityType: EntityType | 'template';
  createdAt: string;
  pauseReason: string | null;
}

export interface StoredConsent {
  id: string;
  propertyAlias: string;
  platform: string;
  platformId: string | null;
  alias: string | null;
  galleryOwner: string | null;
  galleryRepository: string | null;
  galleryTemplateId: string | null;
  consentedBy: string;
  consentedAt: string;
  revokedAt: string | null;
  scope: { type: 'domain' | 'subdomain' | 'routes'; host: string | null; routes: string[] } | null;
}

export interface EventContract {
  id: string;
  eventName: string;
  emitterProperty: string;
  emitterItemId: string | null;
  receiverProperty: string;
  receiverItemId: string | null;
  parametersSchema: Record<string, unknown>;
  mechanism: 'dataLayer' | 'postMessage' | 'server_side';
}

export interface SdkCheck {
  passed: boolean;
  sdkVersion: string | null;
  tagFingerprint: string;
  checkedAt: string;
  detail: string;
}

/** Última revisión de un evento en el sitio publicado. Vale mientras la configuración sea la misma. */
export interface CatalogValidation {
  outcome: 'passed' | 'failed' | 'unavailable';
  reason: string;
  checkedVia: 'datalayer' | 'network' | 'both' | null;
  evidence: unknown;
  validatedAt: string;
  configFingerprint: string;
}

/** Corrección abierta: se cierra sola cuando se publica un cambio en ese evento y se valida. */
export interface CatalogCorrection {
  startedAt: string;
  configFingerprint: string;
}

/** Lo que el plugin vio publicado. GTM no guarda un historial de publicaciones ni quién publicó. */
export interface Publication {
  containerVersionId: string;
  versionName: string | null;
  detectedAt: string;
  source: 'prepared' | 'external';
  isRollback: boolean;
  /** La publicó la persona desde el plugin, con su confirmación. */
  viaPlugin?: boolean;
}

export interface PropertyState {
  activeWorkspaceId: string | null;
  qaEnvironmentId: string | null;
  trackingSdkTagId: string | null;
  sdkCheck: SdkCheck | null;
  /** Última versión opcional del SDK de la que ya se avisó. */
  sdkNotice: string | null;
  /** La persona confirmó cuenta y contenedor. Vale solo para esos mismos datos. */
  writeConfirmed: {
    accountId: string;
    containerId: string;
    /** El que se mostró. Falta en lo confirmado antes de que se anotara. */
    publicId?: string | null;
    email: string;
    at: string;
  } | null;
  /** Huella de los roles confirmados: si alguien edita la nota, hay que confirmarlos otra vez. */
  rolesConfirmed: { fingerprint: string; by: string; at: string } | null;
  preparedVersions: Array<{ containerVersionId: string; name: string; preparedAt: string }>;
  publications: Publication[];
  /** Por ID de tag. */
  validations: Record<string, CatalogValidation>;
  corrections: Record<string, CatalogCorrection>;
}

export interface TagPlacement {
  mode: 'independent' | 'split_by_type';
  pairs: Array<{ customHtmlProperty: string; listenerProperty: string }>;
}

export interface LocalState {
  version: 1;
  /** Carpeta raíz de las notas; null mientras no se elija. */
  notesFolder: string | null;
  /** Cuenta de Google con la que se trabaja cada cliente en este equipo. */
  clientAccounts: Record<string, string>;
  properties: Record<string, PropertyState>;
  pendingItems: PendingItem[];
  managedEntities: ManagedEntity[];
  consents: StoredConsent[];
  contracts: EventContract[];
  rejections: Array<{
    propertyAlias: string;
    workspaceId: string;
    rejectedBy: string;
    rejectedAt: string;
    note: string | null;
  }>;
  tagPlacement: TagPlacement;
  /** Parámetros que el plugin escribió en cada evento de un requerimiento: los demás son de la persona. */
  notedParameters: Record<string, string[]>;
}

const emptyState = (): LocalState => ({
  version: 1,
  notesFolder: null,
  clientAccounts: {},
  properties: {},
  pendingItems: [],
  managedEntities: [],
  consents: [],
  contracts: [],
  rejections: [],
  tagPlacement: { mode: 'independent', pairs: [] },
  notedParameters: {},
});

const emptyProperty = (): PropertyState => ({
  activeWorkspaceId: null,
  qaEnvironmentId: null,
  trackingSdkTagId: null,
  sdkCheck: null,
  sdkNotice: null,
  writeConfirmed: null,
  rolesConfirmed: null,
  preparedVersions: [],
  publications: [],
  validations: {},
  corrections: {},
});

const stateFile = () => dataPath('state.json');

/** Un campo de otro tipo no es un campo que falta: completarlo borraría lo que había. */
function assertShape(parsed: LocalState): void {
  for (const [key, empty] of Object.entries(emptyState())) {
    const value = (parsed as unknown as Record<string, unknown>)[key];
    if (value === undefined || empty === null || typeof empty !== 'object') continue;
    if (value === null || typeof value !== 'object' || Array.isArray(value) !== Array.isArray(empty))
      throw new Error(`${key} no tiene la forma esperada`);
  }
}

export function readState(): LocalState {
  const text = readTextIfExists(stateFile());
  if (text === null) return emptyState();
  let parsed: LocalState | null;
  try {
    parsed = JSON.parse(text) as LocalState | null;
    if (typeof parsed?.version !== 'number') throw new Error('Sin versión');
    if (parsed.version === 1) assertShape(parsed);
  } catch (error) {
    // Nunca se reemplaza por uno vacío: se perderían las pruebas y los permisos.
    throw new AppError(
      'CONFIG_ERROR',
      `El archivo de datos local está dañado: ${stateFile()}. Cámbiale el nombre para empezar uno nuevo.`,
      { cause: error }
    );
  }
  if (parsed.version !== 1) {
    throw new AppError(
      'CONFIG_ERROR',
      'El archivo de datos local es de una versión más nueva del plugin. Actualiza el plugin y vuelve a abrir Claude.'
    );
  }
  return { ...emptyState(), ...parsed };
}

/** Lee, cambia y guarda en un solo turno. Si `change` lanza un error, no se guarda nada. */
export function updateState<T>(change: (state: LocalState) => T): T {
  return withFileTurn('state', () => {
    const state = readState();
    const result = change(state);
    writeTextAtomic(stateFile(), `${JSON.stringify(state, null, 2)}\n`);
    return result;
  });
}

export const propertyState = (alias: string, state = readState()): PropertyState => ({
  ...emptyProperty(),
  ...(Object.hasOwn(state.properties, alias) ? state.properties[alias] : {}),
});

export function updatePropertyState(alias: string, change: (property: PropertyState) => void): void {
  updateState((state) => {
    const property = propertyState(alias, state);
    change(property);
    state.properties[alias] = property;
  });
}
