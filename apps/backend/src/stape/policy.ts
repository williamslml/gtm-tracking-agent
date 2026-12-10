/**
 * Lista permitida de acciones de Stape (docs/SECURITY.md §25). La conexión tiene
 * permisos completos, así que este módulo es el límite: lo que no figura aquí se
 * rechaza. Publicar solo es posible por el camino `publish`.
 */
import { AppError } from '../lib/errors.js';
import type { StapeServer } from './servers.js';

/**
 * - `sync`: lectura para el botón «Sincronizar».
 * - `agent`: herramientas `gtm_` que usa el modelo. Nunca publica.
 * - `publish`: panel de aprobación, tras verificar el registro de aprobación.
 */
export type StapePath = 'sync' | 'agent' | 'publish';

/** Acciones por herramienta. `null` indica una herramienta sin parámetro `action`. */
type Allowlist = Readonly<Record<string, readonly string[] | null>>;

const ENTITY_ACTIONS = ['create', 'get', 'list', 'update', 'remove'] as const;

const GTM: Record<StapePath, Allowlist> = {
  sync: {
    gtm_auth_status: null,
    gtm_account: ['list'],
    gtm_container: ['list'],
  },
  agent: {
    gtm_auth_status: null,
    gtm_account: ['list', 'get'],
    gtm_container: ['list', 'get', 'lookup', 'snippet'],
    gtm_workspace: ['create', 'get', 'list', 'getStatus', 'sync', 'quickPreview', 'resolveConflict', 'createVersion'],
    gtm_tag: ENTITY_ACTIONS,
    gtm_trigger: ENTITY_ACTIONS,
    gtm_variable: ENTITY_ACTIONS,
    // `create` habilita variables integradas (Click Element, Form ID…) para el
    // estilo nativo. Edita el workspace igual que crear un trigger; nunca
    // publica. `remove`/`revert` siguen fuera.
    gtm_built_in_variable: ['list', 'create'],
    gtm_folder: ['create', 'list', 'moveEntitiesToFolder'],
    gtm_template: ['get', 'list', 'importFromGallery'],
    gtm_environment: ['get', 'list'],
    gtm_version: ['get', 'live', 'remove'],
    gtm_version_header: ['list', 'latest'],
  },
  publish: {
    gtm_version: ['get', 'live', 'publish'],
    gtm_version_header: ['list', 'latest'],
  },
};

const GA4_READ: Allowlist = {
  get_account_summaries: null,
  get_property_details: null,
  get_custom_dimensions_and_metrics: null,
  run_report: null,
  run_realtime_report: null,
};

const GA4: Record<StapePath, Allowlist> = {
  sync: { get_account_summaries: null },
  agent: GA4_READ,
  publish: {},
};

const ALLOWLISTS: Record<StapeServer, Record<StapePath, Allowlist>> = { gtm: GTM, ga4: GA4 };

export function assertAllowed(path: StapePath, server: StapeServer, tool: string, args: Record<string, unknown>): void {
  const tools = ALLOWLISTS[server][path];
  const actions = Object.hasOwn(tools, tool) ? tools[tool] : undefined;
  const action = args.action;
  const allowed =
    actions === null ? action === undefined : actions !== undefined && typeof action === 'string' && actions.includes(action);
  if (!allowed) {
    throw new AppError(
      'GTM_PERMISSION_DENIED',
      `No se permite la operación "${tool}${typeof action === 'string' ? `.${action}` : ''}" en este camino.`
    );
  }
}
