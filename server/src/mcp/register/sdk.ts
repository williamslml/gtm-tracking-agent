import { readLiveVersion } from '../../catalog/published.js';
import { sdkRelease } from '../../config/sdk-release.js';
import { getGtmClient, getProperty } from '../../gtm/client.js';
import { listSdkUpdates } from '../../gtm/sdk-updates.js';
import { getSdkRoleBlockReason, TRACKING_SDK_ROLE_MESSAGES } from '../../gtm/tracking-sdk-hub.js';
import { readSdkInstallation, replaceTrackingSdk } from '../../gtm/tracking-sdk-install.js';
import { checkTrackingSdk } from '../../qa/sdk-check.js';
import { installTrackingSdkWithConsent, lookForSiteSdk } from '../../qa/site-sdk.js';
import { propertyState } from '../../store/state.js';
import { AppError } from '../../lib/errors.js';
import { confirmPropertySite } from '../sites.js';
import { aliasParam, workspaceParam, type Registrar } from '../tool.js';

const inWorkspace = { propertyAlias: aliasParam, workspaceId: workspaceParam };

export function registerSdkTools(tool: Registrar): void {
  tool('gtm_get_sdk_status', {
    title: 'Ver el SDK',
    description:
      'Dice qué SDK de tracking carga lo publicado y el workspace: missing, current, other-version, other-origin (otra dirección; se puede migrar a jsDelivr) o duplicated. Si no lo carga este contenedor, abre el sitio y dice en site si ya trae uno: same-sdk (el mismo, en su código o en otro contenedor), name-taken (otra herramienta usa window.tracker) o none, con los eventos que envía solo a la capa de datos. También si a esta propiedad le corresponde tenerlo y la última comprobación en el sitio.',
    input: { propertyAlias: aliasParam, workspaceId: workspaceParam.optional() },
    access: 'read',
    run: async ({ propertyAlias, workspaceId }, context) => {
      const { operation } = context;
      // Sin el permiso para abrir el sitio se responde igual, y se dice que no se miró.
      const lookAtSite = () =>
        confirmPropertySite(context, propertyAlias)
          .then(() => lookForSiteSdk(propertyAlias, operation))
          .catch((error: unknown) => {
            if (!(error instanceof AppError)) throw error;
            return { site: null, siteNotChecked: 'No se abrió el sitio: la persona no lo confirmó.' };
          });
      const property = await getProperty(propertyAlias);
      const workspace = workspaceId ?? property.activeWorkspaceId;
      const [live, tags, blocked] = await Promise.all([
        readLiveVersion(propertyAlias),
        workspace ? getGtmClient().listTags(property, workspace) : null,
        getSdkRoleBlockReason(propertyAlias),
      ]);
      const { commit, version } = sdkRelease();
      const published = readSdkInstallation(live?.tag ?? []);
      const current = tags && readSdkInstallation(tags);
      const isMissing = published.state === 'missing' && (!current || current.state === 'missing');
      return {
        published,
        workspace: current && { workspaceId: workspace, ...current },
        ...(isMissing && blocked === null ? await lookAtSite() : { site: null, siteNotChecked: null }),
        applies: blocked === null,
        reason: blocked && TRACKING_SDK_ROLE_MESSAGES[blocked],
        pluginVersion: version,
        available: commit !== null,
        lastCheck: propertyState(propertyAlias).sdkCheck,
      };
    },
  });

  tool('gtm_list_sdk_updates', {
    title: 'Ver versiones nuevas del SDK',
    description:
      'Dice qué propiedades publican una versión anterior del SDK del plugin, si conviene actualizar (level: recommended u optional) y por qué, en reasons. Con propertyAlias revisa una y anota el aviso: si announce es false, ya se avisó y no se repite. Sin propertyAlias revisa todas. readyInWorkspace: la versión nueva ya está en el workspace y falta publicarla. pluginOutdated: primero hay que actualizar el plugin. No cambia GTM ni abre el sitio.',
    input: { propertyAlias: aliasParam.optional() },
    access: 'local',
    idempotent: true,
    run: ({ propertyAlias }, { operation }) => listSdkUpdates(propertyAlias, operation),
  });

  tool('gtm_ensure_tracking_sdk_installed', {
    title: 'Instalar el SDK',
    description:
      'Instala en el workspace el SDK del plugin, con su trigger Initialization. Es opcional: pregunta antes a la persona si ya tiene uno propio o prefiere tags nativos. Ella lo confirma en un diálogo. No duplica: si el contenedor o el sitio ya lo cargan, no instala otro. Solo para constructores confirmados que admiten el estilo sdk. Después compruébalo con gtm_check_tracking_sdk.',
    input: inWorkspace,
    access: 'write',
    idempotent: true,
    run: async ({ propertyAlias, workspaceId }, context) => {
      const { ask, operation } = context;
      await confirmPropertySite(context, propertyAlias);
      return installTrackingSdkWithConsent(propertyAlias, workspaceId, { ask: (question) => ask(question), operation });
    },
  });

  tool('gtm_update_tracking_sdk', {
    title: 'Actualizar el SDK',
    description: 'Cambia el tag del SDK a la versión que trae el plugin. Solo si ya carga desde jsDelivr. Afecta a todos los eventos que lo usan: compruébalo antes de publicar.',
    input: inWorkspace,
    access: 'write',
    destructive: true,
    idempotent: true,
    run: ({ propertyAlias, workspaceId }) => replaceTrackingSdk(propertyAlias, workspaceId, 'update'),
  });

  tool('gtm_migrate_tracking_sdk', {
    title: 'Migrar el SDK',
    description: 'Cambia por jsDelivr la dirección desde la que carga el SDK en el workspace. La persona lo confirma. El sitio sigue igual hasta que se publique la versión.',
    input: inWorkspace,
    access: 'write',
    destructive: true,
    idempotent: true,
    run: async ({ propertyAlias, workspaceId }, { ask }) => {
      const property = await getProperty(propertyAlias);
      const current = readSdkInstallation(await getGtmClient().listTags(property, workspaceId));
      if (current.state === 'other-origin') {
        await ask({
          message: `Propiedad: ${propertyAlias} (${property.containerPublicId ?? property.containerId})\nHoy carga el SDK desde: ${current.url ?? 'una dirección desconocida'}\nDespués lo cargará desde jsDelivr, versión ${sdkRelease().version}.\n\nNo apagues ese servidor hasta migrar y revisar todos los sitios que lo usan.`,
          confirm: 'Migrar el SDK de esta propiedad',
        });
      }
      return replaceTrackingSdk(propertyAlias, workspaceId, 'migrate');
    },
  });

  tool('gtm_check_tracking_sdk', {
    title: 'Comprobar el SDK en el sitio',
    description:
      'Abre el sitio y comprueba que el SDK cargue desde jsDelivr, con la versión y la integridad correctas, una sola vez y sin que el sitio lo bloquee. Con workspaceId prueba el cambio antes de publicar; sin él, lo que está publicado. Si el sitio rechaza jsDelivr, usa tags nativos.',
    input: { propertyAlias: aliasParam, workspaceId: workspaceParam.optional() },
    access: 'write',
    ownLock: true,
    // Sin workspaceId solo abre el sitio: no escribe en GTM, así que no hay nada que confirmar.
    ownConfirmation: true,
    idempotent: true,
    run: async ({ propertyAlias, workspaceId }, context) => {
      const { operation, allowWrites } = context;
      await confirmPropertySite(context, propertyAlias);
      if (!workspaceId) return checkTrackingSdk(propertyAlias, 'published', operation);
      await allowWrites(propertyAlias);
      return checkTrackingSdk(propertyAlias, { workspaceId }, operation);
    },
  });
}
