/**
 * Instalación del SDK de tracking en el workspace normal. Pasa por la misma preparación de
 * versión que cualquier otro cambio: este módulo nunca publica.
 *
 * Un SDK que carga desde otro origen (un servidor propio de la persona) no se toca al
 * instalar ni al actualizar. Cambiarlo es una migración aparte, con confirmación.
 */
import type { tagmanager_v2 } from 'googleapis';
import { APP_NAME } from '../config/app.js';
import { compareVersions, readSdkSource, requirePublishedSdk, sdkRelease } from '../config/sdk-release.js';
import { AppError } from '../lib/errors.js';
import { childLogger } from '../lib/logger.js';
import { validateCustomHTML } from '../security/validator.js';
import { ensureAgentFolder, recordAgentEntity } from './attribution.js';
import { getGtmClient, getProperty, setTrackingSdkTagId } from './client.js';
import { mergeTagPatch, tagConfigToPayload } from './mappers.js';
import { isSdkInstallTag } from './tagging-style.js';
import { getSdkRoleBlockReason, TRACKING_SDK_ROLE_MESSAGES } from './tracking-sdk-hub.js';

const log = childLogger('gtm.tracking-sdk-install');

export const TRACKING_SDK_TAG_NAME = 'SDK de Tracking';
const INIT_TRIGGER_NAME = 'Initialization - All Pages';
/** Tiempo tras el que se avisa en consola que el SDK no cargó. */
const LOAD_WARNING_MS = 5_000;

export type SdkState = 'missing' | 'current' | 'other-version' | 'other-origin' | 'duplicated';

export interface SdkInstallation {
  state: SdkState;
  tagId: string | null;
  /** Solo con más de uno activo: hay que dejar uno y pausar el resto con gtm_pause_tag. */
  duplicates?: Array<{ tagId: string; name: string }>;
  url: string | null;
  version: string | null;
}

export interface SdkChange extends SdkInstallation {
  changed: boolean;
}

/**
 * El buzón guarda los eventos que se registran antes de que llegue el archivo y avisa en
 * consola si no carga. También anota hasta 20 clics y envíos de formulario ocurridos mientras
 * el archivo viaja, para que el SDK los mida al llegar. `integrity` hace que el navegador
 * rechace un archivo distinto.
 */
export function buildTrackingSdkTagHtml({ url, integrity }: { url: string; integrity: string }): string {
  return `<!-- SDK de Tracking ${APP_NAME} -->
<script>!function(){window.trackerQueue=window.trackerQueue||[];window.tracker=window.tracker||{registerEvent:function(e){window.trackerQueue.push(["register",e])},track:function(e,t){window.trackerQueue.push(["track",e,t])},ecommerce:function(e,t,r){window.trackerQueue.push(["ecommerce",e,t,r])}};setTimeout(function(){window.trackerQueue&&window.trackerQueue.length&&console.warn("[tracking-sdk] el SDK no terminó de cargar: "+window.trackerQueue.length+" evento(s) sin registrar")},${LOAD_WARNING_MS});window.__trackingSdkDispatcher||function(){var n=0,q=window.trackerQueue,h=function(e){if(window.__trackingSdkDispatcher){document.removeEventListener("click",h,!0);document.removeEventListener("submit",h,!0);return}e.target&&n++<20&&q.push(["early",e.type,e.target,location.pathname,Date.now()])};document.addEventListener("click",h,!0);document.addEventListener("submit",h,!0);var e=document.createElement("script");e.src="${url}";e.integrity="${integrity}";e.crossOrigin="anonymous";e.async=!0;(document.head||document.body||document.documentElement).appendChild(e)}()}();</script>`;
}

const htmlOf = (tag: tagmanager_v2.Schema$Tag) => tag.parameter?.find((item) => item.key === 'html')?.value ?? '';

/** Sin la huella y el modo anónimo el navegador acepta cualquier archivo: hay que volver a escribir el tag. */
const isProtected = (html: string) =>
  html.includes(sdkRelease().integrity) && /crossorigin["']?\s*[=:]\s*["']anonymous["']/i.test(html);

/** La versión del plugin solo está al día si el tag también comprueba su integridad. */
function readSourceOf(html: string): ReturnType<typeof readSdkSource> {
  const source = readSdkSource(html);
  return source.kind === 'current' && !isProtected(html) ? { ...source, kind: 'other-version' } : source;
}

const activeSdkTags = (tags: readonly tagmanager_v2.Schema$Tag[]) =>
  tags.filter((tag) => isSdkInstallTag(tag) && tag.paused !== true);

/** ¿El tag que carga el SDK comprueba que el archivo sea el de la versión del plugin? */
export const isSdkVerified = (tags: readonly tagmanager_v2.Schema$Tag[]): boolean =>
  activeSdkTags(tags).every((tag) => isProtected(htmlOf(tag)));

export function readSdkInstallation(tags: readonly tagmanager_v2.Schema$Tag[]): SdkInstallation {
  const installed = activeSdkTags(tags);
  const [tag] = installed;
  if (!tag) return { state: 'missing', tagId: null, url: null, version: null };
  const { kind, url, version } = readSourceOf(htmlOf(tag));
  return {
    state: installed.length > 1 ? 'duplicated' : kind,
    tagId: tag.tagId ?? null,
    url,
    version,
    ...(installed.length > 1
      ? { duplicates: installed.map((item) => ({ tagId: item.tagId ?? '', name: item.name ?? '' })) }
      : {}),
  };
}

async function assertSdkAllowed(propertyAlias: string): Promise<void> {
  const blocked = await getSdkRoleBlockReason(propertyAlias);
  if (blocked) throw new AppError('VALIDATION_ERROR', TRACKING_SDK_ROLE_MESSAGES[blocked]);
}

async function publishedHtml(): Promise<string> {
  const html = buildTrackingSdkTagHtml(await requirePublishedSdk());
  const { valid, errors, warnings } = validateCustomHTML(html);
  if (!valid)
    throw new AppError(
      'VALIDATION_ERROR',
      `El tag del SDK no pasó la validación: ${[...errors, ...warnings].join('; ')}`
    );
  return html;
}

const DUPLICATED =
  'El contenedor tiene más de un tag que carga el SDK. Pausa los que sobran con gtm_pause_tag y deja uno solo.';

export async function installTrackingSdk(propertyAlias: string, workspaceId: string): Promise<SdkChange> {
  await assertSdkAllowed(propertyAlias);
  const client = getGtmClient();
  const property = await getProperty(propertyAlias);
  const tags = await client.listTags(property, workspaceId);
  const current = readSdkInstallation(tags);
  if (current.state === 'duplicated') throw new AppError('VALIDATION_ERROR', DUPLICATED);
  if (current.state !== 'missing') {
    await setTrackingSdkTagId(propertyAlias, current.tagId);
    return { ...current, changed: false };
  }
  if (tags.some(isSdkInstallTag)) {
    throw new AppError(
      'VALIDATION_ERROR',
      'El contenedor ya tiene el tag del SDK, pero está en pausa. Actívalo en vez de instalar otro.'
    );
  }
  const html = await publishedHtml();

  // GTM devuelve el tipo en mayúsculas al crear y en minúsculas al listar.
  let trigger = (await client.listTriggers(property, workspaceId)).find(
    (item) => item.type?.toUpperCase() === 'INIT' && !item.filter?.length
  );
  if (!trigger) {
    trigger = await client.createTrigger(property, workspaceId, { name: INIT_TRIGGER_NAME, type: 'INIT' });
    if (!trigger.triggerId) throw new AppError('GTM_API_ERROR', 'GTM no confirmó el trigger de inicialización.');
    await recordAgentEntity(propertyAlias, 'trigger', trigger.triggerId);
    await ensureAgentFolder(client, property, workspaceId, { triggerId: [trigger.triggerId] });
  }
  const created = await client.createTag(
    property,
    workspaceId,
    tagConfigToPayload({
      name: TRACKING_SDK_TAG_NAME,
      type: 'html',
      parameter: [{ type: 'template', key: 'html', value: html }],
      firingTriggerId: [trigger.triggerId!],
    })
  );
  if (!created.tagId) throw new AppError('GTM_API_ERROR', 'GTM no confirmó el tag del SDK.');
  await recordAgentEntity(propertyAlias, 'tag', created.tagId);
  await setTrackingSdkTagId(propertyAlias, created.tagId);
  await ensureAgentFolder(client, property, workspaceId, { tagId: [created.tagId] });
  log.info({ propertyAlias, workspaceId, tagId: created.tagId }, 'SDK de tracking agregado al workspace');
  return { ...readSdkSourceOf(html), tagId: created.tagId, changed: true };
}

const readSdkSourceOf = (html: string) => {
  const { kind, url, version } = readSourceOf(html);
  return { state: kind, url, version };
};

/**
 * Cambia la versión de un SDK propio, o migra uno que carga desde otro origen. La migración
 * solo la pide quien ya obtuvo la confirmación de la persona.
 */
export async function replaceTrackingSdk(
  propertyAlias: string,
  workspaceId: string,
  action: 'update' | 'migrate'
): Promise<SdkChange> {
  await assertSdkAllowed(propertyAlias);
  const client = getGtmClient();
  const property = await getProperty(propertyAlias);
  const tags = await client.listTags(property, workspaceId);
  const current = readSdkInstallation(tags);
  if (current.state === 'duplicated') throw new AppError('VALIDATION_ERROR', DUPLICATED);
  if (current.state === 'missing')
    throw new AppError('VALIDATION_ERROR', 'Este contenedor no tiene el SDK activo. Instálalo primero.');
  if (current.state === 'current') return { ...current, changed: false };
  if (action === 'update' && current.state === 'other-origin') {
    throw new AppError(
      'VALIDATION_ERROR',
      'Este sitio carga el SDK desde otra dirección y no se modificó. Cambiarlo es una migración, que se confirma por separado.'
    );
  }
  if (action === 'migrate' && current.state === 'other-version')
    throw new AppError('VALIDATION_ERROR', 'Este sitio ya usa jsDelivr: solo hace falta actualizar la versión.');

  if (current.version && compareVersions(current.version, sdkRelease().version) > 0) {
    throw new AppError(
      'VALIDATION_ERROR',
      `Este sitio ya usa la versión ${current.version} del SDK, más nueva que la de este plugin. Actualiza el plugin.`
    );
  }

  const html = await publishedHtml();
  const tag = tags.find((item) => item.tagId === current.tagId)!;
  await client.updateTag(
    property,
    workspaceId,
    current.tagId!,
    mergeTagPatch(tag, { parameter: [{ type: 'template', key: 'html', value: html }] })
  );
  await recordAgentEntity(propertyAlias, 'tag', current.tagId!);
  await setTrackingSdkTagId(propertyAlias, current.tagId);
  log.info(
    { propertyAlias, workspaceId, tagId: current.tagId, action, version: sdkRelease().version },
    'tag del SDK actualizado en el workspace'
  );
  return { ...readSdkSourceOf(html), tagId: current.tagId, changed: true };
}
