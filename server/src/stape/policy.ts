/**
 * Lista permitida de acciones de Stape (docs/SECURITY.md, «La conexión con Stape»). La conexión tiene
 * permisos completos, así que este módulo es el límite: lo que no figura aquí se
 * rechaza. Solo el camino `publish` publica, y lo usa únicamente `approval/publish.ts`
 * después de que la persona lo confirma en un diálogo.
 */
import { AppError } from '../lib/errors.js';
import type { StapeServer } from './servers.js';

/**
 * - `sync`: lectura para el botón «Sincronizar».
 * - `agent`: herramientas `gtm_` que usa el modelo. Nunca publica.
 * - `publish`: publicar una versión que ya existe. Nada más.
 */
export type StapePath = 'sync' | 'agent' | 'publish';

/** Acciones por herramienta. `null` indica una herramienta sin parámetro `action`. */
type Allowlist = Readonly<Record<string, readonly string[] | null>>;

const ENTITY_READS = ['get', 'list'] as const;
const ENTITY_WRITES = ['create', 'update', 'remove'] as const;

const GTM: Record<StapePath, Allowlist> = {
  sync: {
    gtm_auth_status: null,
    gtm_account_read: ['list'],
    gtm_container_read: ['list'],
  },
  agent: {
    gtm_auth_status: null,
    gtm_account_read: ['list', 'get'],
    gtm_container_read: ['list', 'get', 'lookup', 'snippet'],
    gtm_workspace_read: ['get', 'list', 'getStatus', 'quickPreview'],
    gtm_workspace_write: ['create', 'sync', 'resolveConflict', 'createVersion'],
    gtm_tag_read: ENTITY_READS,
    gtm_tag_write: ENTITY_WRITES,
    gtm_trigger_read: ENTITY_READS,
    gtm_trigger_write: ENTITY_WRITES,
    gtm_variable_read: ENTITY_READS,
    gtm_variable_write: ENTITY_WRITES,
    gtm_built_in_variable_read: ['list'],
    // `create` habilita variables integradas (Click Element, Form ID…) para el
    // estilo nativo. Edita el workspace igual que crear un trigger; nunca
    // publica. `remove`/`revert` siguen fuera.
    gtm_built_in_variable_write: ['create'],
    gtm_folder_read: ['list'],
    gtm_folder_write: ['create', 'moveEntitiesToFolder'],
    gtm_template_read: ['get', 'list'],
    gtm_template_write: ['importFromGallery'],
    gtm_environment_read: ['get', 'list'],
    gtm_version_read: ['get', 'live'],
    // Esta herramienta también publica: solo se admite borrar una versión.
    gtm_version_write: ['remove'],
    gtm_version_header_read: ['list', 'latest'],
  },
  // `setLatest`, `update` y `undelete` siguen fuera: publicar no reescribe versiones.
  publish: { gtm_version_write: ['publish'] },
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
    actions === null
      ? action === undefined
      : actions !== undefined && typeof action === 'string' && actions.includes(action);
  if (!allowed) {
    throw new AppError(
      'GTM_PERMISSION_DENIED',
      `No se permite la operación "${tool}${typeof action === 'string' ? `.${action}` : ''}" en este camino.`
    );
  }
}
