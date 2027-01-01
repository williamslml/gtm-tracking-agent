/** gtm_delete_workspace: borra un workspace que no sea el predeterminado, con un diálogo que dice qué se pierde. */
import type { tagmanager_v2 } from 'googleapis';
import { stripAgentPrefix } from '../../gtm/attribution.js';
import { clearActiveWorkspaceIfMatches, getGtmClient, getProperty } from '../../gtm/client.js';
import { cleanupDeletedManagedEntities } from '../../gtm/folder-sync.js';
import { discardPendingItemsForWorkspace } from '../../gtm/pending-items.js';
import { containerLabel, dialogText } from '../../lib/dialog.js';
import { AppError } from '../../lib/errors.js';
import { childLogger } from '../../lib/logger.js';
import type { Question } from '../ask.js';
import type { FirstWrites } from '../tool.js';

const log = childLogger('mcp.gtm.tools');

const DEFAULT_NAME = 'default workspace';
const LISTED = 15;

const isDefaultName = (workspace: tagmanager_v2.Schema$Workspace) =>
  workspace.name?.trim().toLowerCase() === DEFAULT_NAME;

/**
 * GTM no marca cuál es el predeterminado: se reconoce por su nombre. Si alguien lo renombró, no se puede
 * saber cuál es y no se borra ninguno.
 */
export function assertWorkspaceCanBeDeleted(
  workspaces: readonly tagmanager_v2.Schema$Workspace[],
  workspaceId: string
): { target: tagmanager_v2.Schema$Workspace; fallback: tagmanager_v2.Schema$Workspace } {
  const target = workspaces.find((item) => item.workspaceId === workspaceId);
  if (!target) throw new AppError('VALIDATION_ERROR', `El workspace "${workspaceId}" no existe en este contenedor.`);
  if (workspaces.length < 2)
    throw new AppError('VALIDATION_ERROR', 'Es el único workspace del contenedor, así que no se borra.');
  if (isDefaultName(target))
    throw new AppError('VALIDATION_ERROR', 'Es el workspace predeterminado de GTM y no se borra.');
  const fallback = workspaces.find(isDefaultName);
  if (!fallback)
    throw new AppError(
      'VALIDATION_ERROR',
      'Ningún workspace se llama «Default Workspace»: no se puede saber cuál es el predeterminado, así que no se borra ninguno. Bórralo en la web de GTM.'
    );
  return { target, fallback };
}

const LABELS: Record<string, string> = {
  tag: 'Tag',
  trigger: 'Trigger',
  variable: 'Variable',
  folder: 'Carpeta',
  customTemplate: 'Plantilla',
  builtInVariable: 'Variable integrada',
  zone: 'Zona',
  client: 'Cliente',
  transformation: 'Transformación',
  gtagConfig: 'Configuración de Google',
};
const CHANGE: Record<string, string> = { added: 'nuevo', updated: 'editado', deleted: 'borrado' };

/** Una línea por cambio sin publicar del workspace. */
function lostChanges(status: tagmanager_v2.Schema$GetWorkspaceStatusResponse): string[] {
  return (status.workspaceChange ?? []).flatMap((change) => {
    const kind = Object.keys(LABELS).find((key) => (change as Record<string, unknown>)[key]);
    if (!kind) return [];
    const entity = (change as Record<string, { name?: string | null; type?: string | null }>)[kind]!;
    const name = dialogText(stripAgentPrefix(entity.name ?? entity.type ?? ''), 80);
    const what = CHANGE[change.changeStatus ?? ''];
    return [`• ${LABELS[kind]} «${name}»${what ? ` (${what})` : ''}`];
  });
}

export interface DeleteWorkspaceResult {
  workspaceId: string;
  name: string;
  lostChanges: number;
  warnings: string[];
}

export async function deleteWorkspace(
  propertyAlias: string,
  workspaceId: string,
  {
    ask,
    firstWrites,
    signal,
  }: {
    ask: (question: Question) => Promise<unknown>;
    firstWrites: (...aliases: string[]) => Promise<FirstWrites | null>;
    signal?: AbortSignal;
  }
): Promise<DeleteWorkspaceResult> {
  const client = getGtmClient();
  const property = await getProperty(propertyAlias);
  const { target, fallback } = assertWorkspaceCanBeDeleted(await client.listWorkspaces(property), workspaceId);
  // Sin poder leer qué se pierde, no se pregunta ni se borra.
  const lines = lostChanges(await client.getWorkspaceStatus(property, workspaceId));
  const name = target.name ?? workspaceId;
  const permission = await firstWrites(propertyAlias);
  signal?.throwIfAborted();
  await ask({
    message: [
      `¿Borrar el workspace «${dialogText(name, 80)}»? No se puede deshacer.`,
      `${dialogText(propertyAlias)} (${containerLabel(property)})`,
      lines.length === 0
        ? 'No tiene cambios pendientes: lo que se hizo en él ya está en una versión.'
        : [
            `Se ${lines.length === 1 ? 'pierde 1 cambio' : `pierden ${lines.length} cambios`} sin publicar:`,
            ...lines.slice(0, LISTED),
            ...(lines.length > LISTED ? [`y ${lines.length - LISTED} más`] : []),
          ].join('\n'),
      ...(permission ? [permission.text] : []),
      'El sitio no cambia.',
    ].join('\n\n'),
    confirm: 'Sí, borrar el workspace',
  });
  signal?.throwIfAborted();
  permission?.save();
  await client.deleteWorkspace(property, workspaceId);

  await clearActiveWorkspaceIfMatches(propertyAlias, workspaceId);
  await discardPendingItemsForWorkspace(propertyAlias, workspaceId);
  const warnings: string[] = [];
  try {
    await cleanupDeletedManagedEntities(propertyAlias, fallback.workspaceId!);
  } catch (error) {
    log.warn({ err: error, propertyAlias }, 'no se pudo olvidar lo que se fue con el workspace');
    warnings.push(
      'El workspace se borró, pero no se pudo revisar qué elementos del plugin se fueron con él. Se revisa con gtm_sync_agent_folder.'
    );
  }
  return { workspaceId, name, lostChanges: lines.length, warnings };
}
