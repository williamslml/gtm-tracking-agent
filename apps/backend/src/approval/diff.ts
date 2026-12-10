/**
 * Diff de lo que va a publicarse — ver REQUIREMENTS.md "④ Panel de
 * aprobación": "Diff de lo que va a publicarse: qué se agrega, qué se
 * modifica." TECH_STACK.md eligió jsondiffpatch (diff estructurado de
 * tags/triggers) + `diff` (texto plano del Custom HTML) para esto (sección
 * 3.4); hasta ahora ambas dependencias estaban instaladas sin ningún código
 * que las usara — es este módulo.
 *
 * Compara el estado actual del workspace contra la última versión
 * publicada (si existe alguna). Si la propiedad nunca publicó nada, el
 * lado "live" queda vacío — todo el workspace se muestra como agregado.
 */
import * as jsondiffpatch from 'jsondiffpatch';
import { diffLines, type Change } from 'diff';
import type { tagmanager_v2 } from 'googleapis';
import { getGtmClientForCredential, getProperty } from '../gtm/client.js';
import { resolveAgentCredential } from '../gtm/credentials.js';
import { usesStape } from '../stape/desktop-user.js';
import { readWorkspace, readWorkspaceIfChanged } from './workspace-snapshot.js';
import { gtmTagToEntity, gtmTriggerToEntity, gtmVariableToEntity } from '../gtm/mappers.js';
import { getPauseReasons, stripAgentPrefix } from '../gtm/attribution.js';
import { TRACKING_SDK_TAG_NAME } from '../gtm/tracking-sdk-install.js';
import type { Tag, Trigger, Variable } from '../gtm/types.js';
import { childLogger } from '../lib/logger.js';

const differ = jsondiffpatch.create();
const log = childLogger('approval.diff');

interface ContainerState {
  tags: Tag[];
  triggers: Trigger[];
  variables: Variable[];
}

export interface CustomHtmlDiff {
  tagId: string;
  tagName: string;
  changes: Change[];
}

export interface WorkspaceDiff {
  live: ContainerState;
  /** `unavailable` no debe interpretarse como "nunca publicado" ni como un live vacío. */
  liveStatus?: 'available' | 'never_published' | 'unavailable';
  workspace: ContainerState;
  delta: unknown;
  customHtmlDiffs: CustomHtmlDiff[];
  /** Por tagId, solo para tags actualmente pausados — REQUIREMENTS.md "④": "qué queda pausado y por qué". */
  pauseReasons: Record<string, string>;
}

/**
 * Vista de **presentación** del diff para el Panel de aprobación: saca el tag
 * del SDK de tracking, que por decisión protegida del producto nunca aparece en
 * Aprobación (ni en Catálogo, Pendientes, Monitoreo ni Chat — ver CLAUDE.md y
 * SECURITY.md). Hace falta porque el tag del SDK puede tener un cambio real en
 * el workspace: desde que `ensureTrackingSdkInstalled` refresca su html sin
 * publicar (ver CLAUDE.md), el diff contra la versión publicada lo
 * muestra como modificado.
 *
 * OJO: se aplica SOLO a lo que se devuelve por HTTP. `computeWorkspaceDiff`
 * queda intacto a propósito — el guard de auto-publicación
 * (`isWorkspaceCleanExceptSdkInstall`) necesita ver el tag del SDK en el
 * workspace para poder validar que es el único cambio.
 */
export function withoutTrackingSdkInstall(diff: WorkspaceDiff): WorkspaceDiff {
  const isSdkTag = (name: string | undefined): boolean =>
    stripAgentPrefix(name ?? '') === stripAgentPrefix(TRACKING_SDK_TAG_NAME);
  const live = { ...diff.live, tags: diff.live.tags.filter((tag) => !isSdkTag(tag.name)) };
  const workspace = { ...diff.workspace, tags: diff.workspace.tags.filter((tag) => !isSdkTag(tag.name)) };
  const customHtmlDiffs = diff.customHtmlDiffs.filter((entry) => !isSdkTag(entry.tagName));
  return {
    ...diff,
    live,
    workspace,
    customHtmlDiffs,
    // El `delta` se calculaba ANTES del filtro, así que el tag del SDK seguía
    // apareciendo ahí aunque la regla del producto es que no aparezca nunca en
    // Aprobación (auditoría 2026-09-19). Se filtra sobre los estados filtrados;
    // el tipo es `unknown` (lo devuelve la librería de diff), así que se comprueba
    // que sea un array antes de tocarlo.
    delta: Array.isArray(diff.delta)
      ? diff.delta.filter((entrada: { name?: string } | null) => !isSdkTag(entrada?.name ?? undefined))
      : diff.delta,
  };
}

/**
 * El Panel de aprobación muestra el estado real del workspace a un humano,
 * no una entrada técnica para el modelo — el prefijo `[Agent]` (necesario
 * para que el modelo distinga sus propias entidades, ver
 * src/gtm/attribution.ts) es ruido acá. Solo se despoja el nombre visible;
 * `raw` conserva la respuesta original de GTM sin tocar.
 */
function stripPrefixes(state: ContainerState): ContainerState {
  return {
    tags: state.tags.map((tag) => ({ ...tag, name: stripAgentPrefix(tag.name) })),
    triggers: state.triggers.map((trigger) => ({ ...trigger, name: stripAgentPrefix(trigger.name) })),
    variables: state.variables.map((variable) => ({ ...variable, name: stripAgentPrefix(variable.name) })),
  };
}

/** El contenido de un tag de Custom HTML viaja en su parámetro `html`. */
function extractHtmlContent(tag: Tag): string | null {
  const raw = tag.raw as tagmanager_v2.Schema$Tag;
  if (raw.type !== 'html') return null;
  return raw.parameter?.find((p) => p.key === 'html')?.value ?? null;
}

/**
 * Diff línea por línea del Custom HTML — más legible que el diff
 * estructurado de jsondiffpatch para un bloque grande de HTML/JS. Solo
 * incluye tags de tipo 'html' presentes en el workspace; si el tag es
 * nuevo (no estaba en `live`), el diff completo aparece como agregado.
 */
function computeCustomHtmlDiffs(live: ContainerState, workspace: ContainerState): CustomHtmlDiff[] {
  const liveById = new Map(live.tags.map((t) => [t.entityId, t]));
  const diffs: CustomHtmlDiff[] = [];

  for (const tag of workspace.tags) {
    const newHtml = extractHtmlContent(tag);
    if (newHtml === null) continue;

    const liveTag = liveById.get(tag.entityId);
    const oldHtml = liveTag ? (extractHtmlContent(liveTag) ?? '') : '';
    if (oldHtml === newHtml) continue;

    diffs.push({ tagId: tag.entityId, tagName: tag.name, changes: diffLines(oldHtml, newHtml) });
  }
  return diffs;
}

/** `reuse` solo para mostrar: las guardas previas a publicar leen siempre lo actual. */
export async function computeWorkspaceDiff(propertyAlias: string, workspaceId: string, { reuse = false } = {}): Promise<WorkspaceDiff> {
  const credential = await resolveAgentCredential(propertyAlias);
  const client = getGtmClientForCredential(credential);
  const property = await getProperty(propertyAlias);

  const read = reuse && usesStape() ? readWorkspaceIfChanged : readWorkspace;
  const { tags, triggers, variables } = await read(client, property, workspaceId);
  const workspace: ContainerState = {
    tags: tags.map(gtmTagToEntity),
    triggers: triggers.map(gtmTriggerToEntity),
    variables: variables.map(gtmVariableToEntity),
  };

  let liveStatus: WorkspaceDiff['liveStatus'];
  let liveVersion: Awaited<ReturnType<typeof client.getLiveVersion>> | null;
  try {
    liveVersion = await client.getLiveVersion(property);
    liveStatus = liveVersion ? 'available' : 'never_published';
  } catch (error) {
    // Un live vacío produce visualmente el mismo resultado que una propiedad
    // sin publicaciones. Exponer el estado evita que el panel sugiera una
    // revisión completa basada en una respuesta de GTM que no pudimos leer.
    liveVersion = null;
    liveStatus = 'unavailable';
    log.warn({ propertyAlias, workspaceId, err: error }, 'no se pudo obtener la versión live para el diff');
  }
  const live: ContainerState = liveVersion
    ? {
        tags: (liveVersion.tag ?? []).map(gtmTagToEntity),
        triggers: (liveVersion.trigger ?? []).map(gtmTriggerToEntity),
        variables: (liveVersion.variable ?? []).map(gtmVariableToEntity),
      }
    : { tags: [], triggers: [], variables: [] };

  const strippedLive = stripPrefixes(live);
  const strippedWorkspace = stripPrefixes(workspace);

  const delta = differ.diff(strippedLive, strippedWorkspace);
  const customHtmlDiffs = computeCustomHtmlDiffs(strippedLive, strippedWorkspace);

  const pausedTagIds = strippedWorkspace.tags
    .filter((tag) => (tag.raw as tagmanager_v2.Schema$Tag).paused === true)
    .map((tag) => tag.entityId);
  const pauseReasons = await getPauseReasons(propertyAlias, pausedTagIds);

  return { live: strippedLive, liveStatus, workspace: strippedWorkspace, delta, customHtmlDiffs, pauseReasons };
}
