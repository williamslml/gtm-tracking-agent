/**
 * Orquesta "instalar el SDK de tracking (ver tracking-sdk-install.ts) en su
 * propio workspace aislado y publicarlo" — extraído de onboarding-routes.ts
 * para que un segundo llamador (la ruta manual
 * `POST /api/properties/:propertyAlias/sdk-install`, gtm/routes.ts) pueda
 * reusar exactamente la misma lógica sin duplicarla.
 *
 * Resuelve su propio workspace (`getOrCreateSdkWorkspace`, exclusivo del
 * SDK — nunca el workspace donde el chat va acumulando otros tags) a
 * propósito: así nada más puede terminar en ese diff, y la publicación
 * automática deja de depender de que el workspace principal esté "limpio"
 * en ese momento (pedido explícito, 2026-09-14).
 *
 * A diferencia de `ensureTrackingSdkInstalled` (que solo instala), esta
 * función SÍ puede lanzar por cualquier error real de GTM — quien la llama
 * decide si lo swallowea (onboarding, para nunca bloquear la conexión de la
 * propiedad) o lo deja propagar (la ruta manual, donde mostrar el error real
 * es todo el punto).
 */
import {
  ensureTrackingSdkInstalled,
  getOrCreateSdkWorkspace,
  isWorkspaceCleanExceptSdkInstall,
} from './tracking-sdk-install.js';
import { trackingSdkUrlFor } from './sdk-origin.js';
import { getGtmClientForCredential, getProperty, setTrackingSdkTagId } from './client.js';
import { computeWorkspaceDiff } from '../approval/diff.js';
import { createApprovalRecord } from '../approval/store.js';
import { gtm_create_version, gtm_publish_version } from '../mcp/tools/gtm.tools.js';
import type { ResolvedGtmCredential } from './credentials.js';
import { getTrackingSdkRoleStatus, type TrackingSdkRoleStatus } from './tracking-sdk-hub.js';

export type InstallAndPublishTrackingSdkResult =
  | TrackingSdkRoleStatus
  | { status: 'sdk-not-configured' }
  | { status: 'already-installed'; tagId: string }
  | { status: 'installed-and-published'; tagId: string; containerVersionId: string }
  | { status: 'installed-not-published'; tagId: string };

export type TrackingSdkStatus =
  | TrackingSdkRoleStatus
  | { status: 'sdk-not-configured' }
  | { status: 'not-installed' }
  | { status: 'installed' };

/**
 * Consulta de SOLO LECTURA (pedido explícito, 2026-09-14: "si está
 * instalado en detalle de propiedad debería estar instalado, de lo
 * contrario debe salir NO instalado" — el popup necesita mostrar el estado
 * real sin tener que apretar el botón).
 *
 * Bug real corregido (2026-09-14): antes este chequeo dependía de que el
 * workspace aislado del SDK (`findSdkWorkspace`) siguiera existiendo. Pero
 * la API de GTM borra el workspace de origen como efecto colateral de
 * `workspaces.create_version` (documentado en la propia librería
 * `googleapis`: "Creates a Container Version from the entities present in
 * the workspace, deletes the workspace..."), y `installAndPublishTrackingSdk`
 * llama a `gtm_create_version` sobre ese mismo workspace para publicar — así
 * que apenas se instala con éxito una vez, el workspace desaparece y este
 * chequeo volvía a decir "not-installed" aunque el tag siguiera публикado.
 * Ahora "instalado" se resuelve siempre contra `trackingSdkTagId`
 * (gtm/client.ts, guardado la primera vez que se publica con éxito) y la
 * última versión publicada real del contenedor — nunca contra la existencia
 * de un workspace, que es efímero por diseño de la propia API.
 */
export async function getTrackingSdkStatus(
  propertyAlias: string,
  credential?: ResolvedGtmCredential
): Promise<TrackingSdkStatus> {
  // Solo un constructor confirmado que admite el estilo `sdk` lleva el SDK
  // (punto único de decisión: `getTrackingSdkRoleStatus`, tracking-sdk-hub.ts).
  const roleStatus = await getTrackingSdkRoleStatus(propertyAlias, credential);
  if (roleStatus) return roleStatus;

  // Sin espacio asociado a la propiedad no hay URL del SDK (cada espacio lo sirve desde su Worker).
  const property = await getProperty(propertyAlias);
  if (!trackingSdkUrlFor(property)) {
    return { status: 'sdk-not-configured' };
  }
  if (!property.trackingSdkTagId) {
    return { status: 'not-installed' };
  }

  const client = getGtmClientForCredential(credential);
  const liveVersion = await client.getLiveVersion(property).catch(() => null);
  const published = (liveVersion?.tag ?? []).some((tag) => tag.tagId === property.trackingSdkTagId);
  return published ? { status: 'installed' } : { status: 'not-installed' };
}

export async function installAndPublishTrackingSdk(
  propertyAlias: string,
  credential: ResolvedGtmCredential | undefined,
  approvedByEmail: string
): Promise<InstallAndPublishTrackingSdkResult> {
  // Antes de tocar GTM: el SDK va solo en contenedores con rol `builder`
  // confirmado por una persona (decisiones del usuario, 2026-12-05) y que
  // admiten el estilo `sdk` (una propiedad solo nativa responde `not-needed`).
  // Punto único de decisión: `getTrackingSdkRoleStatus` (tracking-sdk-hub.ts,
  // container-roles.ts). Tracking, no gestionado, sin rol confirmado o solo
  // nativo: ni se instala ni se publica; si un contenedor de tracking ya lo
  // tiene publicado, solo se informa, nunca se borra solo.
  const roleStatus = await getTrackingSdkRoleStatus(propertyAlias, credential);
  if (roleStatus) return roleStatus;

  // Chequeo temprano acá también (`ensureTrackingSdkInstalled` lo repite):
  // sin esto, se crearía el workspace aislado en GTM aunque no haya nada
  // para instalar todavía.
  const propertyBeforeInstall = await getProperty(propertyAlias);
  if (!trackingSdkUrlFor(propertyBeforeInstall)) {
    return { status: 'sdk-not-configured' };
  }

  // Atajo, bug real corregido (2026-09-14): la API de GTM borra el workspace
  // aislado del SDK apenas `gtm_create_version` lo publica (ver el
  // comentario largo en `getTrackingSdkStatus` de este mismo archivo) — así
  // que si ya se publicó una vez antes, NO hay que crear un workspace nuevo
  // cada vez que se aprieta "Verificar" (eso es justo el bug reportado: "solo
  // creo un workspace, vacío y nada más"). Se chequea primero contra
  // `trackingSdkTagId`, sin tocar workspaces para nada.
  if (propertyBeforeInstall.trackingSdkTagId) {
    const client = getGtmClientForCredential(credential);
    const liveVersion = await client.getLiveVersion(propertyBeforeInstall).catch(() => null);
    const stillLive = (liveVersion?.tag ?? []).some((tag) => tag.tagId === propertyBeforeInstall.trackingSdkTagId);
    if (stillLive) {
      return { status: 'already-installed', tagId: propertyBeforeInstall.trackingSdkTagId };
    }
    // Si no sigue vivo, alguien lo borró a mano en GTM — se recrea abajo por
    // nombre exacto (ver el comentario largo en ensureTrackingSdkInstalled
    // sobre por qué ya no se matchea "cualquier tag html" del workspace).
  }

  const workspaceId = await getOrCreateSdkWorkspace(propertyAlias, credential);
  const result = await ensureTrackingSdkInstalled(propertyAlias, workspaceId, credential);
  if (!result.installed) {
    return { status: result.reason };
  }

  // Bug real corregido (2026-09-14): antes, `result.alreadyExisted` cortaba
  // ACÁ con `already-installed` sin chequear nada más — "el tag ya existe
  // en el workspace" no es lo mismo que "el tag ya está publicado". Una
  // corrida anterior pudo haber creado el tag pero fallado (o quedado
  // bloqueada, ver el bug de más abajo) antes de publicarlo — en ese caso
  // esta función volvía a decir "ya estaba instalado" sin nunca intentar
  // publicarlo, mintiendo sobre el estado real. Ahora SIEMPRE se mira el
  // diff: si el tag ya está en `live` (ya se publicó alguna vez, sea de
  // esta corrida o de una anterior), recién ahí es `already-installed` sin
  // tocar GTM de nuevo; si no, se intenta publicar sin importar si el tag
  // se acaba de crear o ya estaba ahí de una corrida anterior.
  const diff = await computeWorkspaceDiff(propertyAlias, workspaceId);
  const alreadyPublished = diff.live.tags.some((tag) => tag.entityId === result.tagId);
  if (alreadyPublished) {
    // Fila vieja, de antes de que existiera `trackingSdkTagId` (ver
    // db/schema.ts) — se completa acá para que el atajo de arriba empiece a
    // funcionar desde la próxima vez, sin depender de que este workspace
    // (que ya está a punto de desaparecer en cualquier próximo publish real)
    // siga existiendo.
    await setTrackingSdkTagId(propertyAlias, result.tagId);
    return { status: 'already-installed', tagId: result.tagId };
  }

  // Publicación automática — SOLO para este tag fijo y el trigger que lo
  // dispara, nunca para nada generado por el modelo (ver SECURITY.md, regla
  // no negociable de aprobación humana). Solo se considera "revisado" si el
  // workspace no tiene NADA más sin revisar — si el contenedor ya tenía
  // otros cambios, se deja instalado nomás y el panel de Aprobación normal
  // se encarga.
  //
  // Bug real corregido (2026-09-14): acá se pasaba `result.triggerId` solo
  // cuando `result.triggerCreated` era true — así que si el trigger de
  // inicialización YA estaba en el workspace pero todavía sin publicar (ej.
  // alguien lo había creado a mano en GTM, sin publicar todavía),
  // `ensureTrackingSdkInstalled` lo reusaba (triggerCreated: false) pero acá
  // no se lo pasaba al guard, así que el diff lo veía como "otro cambio sin
  // revisar" y bloqueaba la auto-publicación aunque el ÚNICO cambio real
  // fuera el tag+trigger del SDK. Se pasa siempre `result.triggerId` — el
  // guard igual sigue exigiendo que sea justo ESE trigger (nunca cualquier
  // otro) para no auto-publicar.
  if (!isWorkspaceCleanExceptSdkInstall(diff, result.tagId, result.triggerId)) {
    return { status: 'installed-not-published', tagId: result.tagId };
  }

  const { containerVersionId } = await gtm_create_version(
    propertyAlias,
    workspaceId,
    `sdk-install-${Date.now()}`,
    credential
  );
  const approval = await createApprovalRecord({
    propertyAlias,
    action: 'publish',
    containerVersionId,
    approvedBy: approvedByEmail,
  });
  await gtm_publish_version(propertyAlias, containerVersionId, approval.id);
  // Se guarda DESPUÉS de publicar con éxito — el workspace que se acaba de
  // usar ya no existe (GTM lo borró al crear la versión), así que esta es la
  // única referencia durable que le queda al sistema para saber "instalado"
  // la próxima vez (ver getTrackingSdkStatus y el atajo al principio de esta
  // función).
  await setTrackingSdkTagId(propertyAlias, result.tagId);
  return { status: 'installed-and-published', tagId: result.tagId, containerVersionId };
}
