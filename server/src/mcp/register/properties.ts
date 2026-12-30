import { z } from 'zod';
import { containerLabel, dialogText } from '../../lib/dialog.js';
import { withProcessLock } from '../../lib/process-lock.js';
import { withCancellableBrowser } from '../../browser/cancellable.js';
import { detectContainerRoles } from '../../gtm/container-detection.js';
import {
  describeScopeText,
  findBuilderConflicts,
  getContainerRole,
  listContainerRoles,
  normalizeHost,
  planContainerRoles,
} from '../../gtm/container-roles.js';
import {
  assertCanRegister,
  assertNotedContainer,
  confirmWrites,
  forgetProperty,
  getProperty,
  isWriteConfirmed,
  listProperties,
  registerProperty,
  renameProperty,
  setPropertyDisconnected,
  updateProperty,
} from '../../gtm/client.js';
import { normalizeTaggingStyles } from '../../gtm/tagging-style.js';
import { publishedSdkWarnings } from '../../gtm/tracking-sdk-hub.js';
import { gtm_detect_tagging_style } from '../tools/gtm.tools.js';
import { AppError } from '../../lib/errors.js';
import { assertPublicHttpUrl } from '../../lib/ssrf-guard.js';
import { googleSync } from '../../stape/sync.js';
import { connections } from '../../stape/connection.js';
import { clientAccounts, rememberAccount } from '../../store/client-accounts.js';
import { propertyState } from '../../store/state.js';
import { findPropertyNote } from '../../store/properties.js';
import { isPublicSuffix } from '../../lib/public-suffix.js';
import { confirmSites, isOwnHost } from '../sites.js';
import { aliasParam, assertConnected, idParam, type Registrar } from '../tool.js';

const urlParam = z.string().url().max(2_000);
const stylesParam = z
  .array(z.enum(['sdk', 'native']))
  .min(1)
  .max(2);
/** Sin saltos de línea ni caracteres invisibles: el alcance se muestra en un diálogo. */
const isPrintable = (text: string) => /^[^\p{Cc}\p{Cf}\u2028\u2029]*$/u.test(text);
const NOT_PRINTABLE = 'No uses saltos de línea ni caracteres invisibles.';

export const scopeParam = z
  .strictObject({
    type: z.enum(['domain', 'subdomain', 'routes']),
    host: z.string().max(253).refine(isPrintable, NOT_PRINTABLE).nullish(),
    routes: z.array(z.string().max(300).refine(isPrintable, NOT_PRINTABLE)).max(50).optional(),
  })
  .describe('Dónde aplica: todo el dominio, un subdominio o unas rutas. Gana lo más específico.');

const ROLE = { builder: 'constructor', tracking: 'distribuidor' } as const;
const STYLE = { sdk: 'SDK de tracking', native: 'tags nativos' } as const;
const stylesText = (styles: ReadonlyArray<keyof typeof STYLE>) => styles.map((style) => STYLE[style]).join(' y ');

async function findContainer(accountId: string, containerId: string) {
  const look = (snapshot: Awaited<ReturnType<typeof googleSync.snapshot>>) =>
    snapshot?.gtm
      .find((account) => account.accountId === accountId)
      ?.containers.find((container) => container.containerId === containerId);
  const container = look(await googleSync.snapshot()) ?? look((await googleSync.sync()).snapshot);
  if (!container)
    throw new AppError(
      'VALIDATION_ERROR',
      'Tu conexión no llega a ese contenedor web. Revisa la lista con gtm_list_accounts.'
    );
  return container;
}

async function describeProperty(alias: string) {
  const property = await getProperty(alias);
  const role = await getContainerRole(alias);
  return {
    ...property,
    roles: role.roles,
    rolesConfirmed: role.confirmed,
    scope: describeScopeText(role.scope),
    receivesFrom: role.receivesFrom,
    writesConfirmed: propertyState(alias).writeConfirmed !== null,
    googleAccount: clientAccounts().find((item) => item.client === property.client)?.googleAccount ?? null,
  };
}

export function registerPropertyTools(tool: Registrar): void {
  tool('gtm_list_properties', {
    title: 'Ver propiedades',
    description:
      'Lista las propiedades registradas en el plugin, con su cliente, contenedor, roles, estilos y vínculo con GA4.',
    input: {},
    access: 'read',
    run: async () => Promise.all((await listProperties()).map((property) => describeProperty(property.alias))),
  });

  tool('gtm_register_property', {
    title: 'Registrar propiedades',
    description:
      'Registra en el plugin uno o varios contenedores web de un cliente. Manda todos los que haya que registrar en properties: así se pide permiso una sola vez, con la lista completa. Elige accountId y containerId de gtm_list_accounts, nunca los escribas de memoria. Si uno no es válido, no se registra ninguno. No cambia nada en GTM. Devuelve cómo está etiquetado hoy cada uno, para proponer los roles y los estilos.',
    input: {
      client: z.string().trim().min(1).max(80).describe('Cliente al que pertenecen: agrupa sus contenedores y notas.'),
      properties: z
        .array(
          z.strictObject({
            alias: z.string().trim().min(1).max(80).describe('Nombre corto y único.'),
            accountId: idParam,
            containerId: idParam,
            baseUrl: urlParam.describe('Página donde se prueba el sitio. Mejor una de pruebas que producción.'),
            description: z.string().max(300).optional(),
          })
        )
        .min(1)
        .max(10),
    },
    access: 'local',
    idempotent: true,
    run: async ({ client, properties }, context) => {
      const repeated = (values: string[]) => new Set(values).size !== values.length;
      if (
        repeated(properties.map((item) => item.alias)) ||
        repeated(properties.map((item) => `${item.accountId}/${item.containerId}`))
      ) {
        throw new AppError('VALIDATION_ERROR', 'Hay un nombre o un contenedor repetido en la lista.');
      }
      // Volver a registrar una propiedad con otro sitio es cambiarle la dirección.
      const moved = properties.filter((item) => {
        const saved = findPropertyNote(item.alias)?.baseUrl;
        return saved && normalizeHost(saved) !== normalizeHost(item.baseUrl);
      });
      if (moved.length > 0)
        await confirmSites(
          context,
          moved.map((item) => item.baseUrl)
        );
      const inputs = [];
      for (const item of properties) {
        await assertPublicHttpUrl(item.baseUrl);
        const container = await findContainer(item.accountId, item.containerId);
        await assertCanRegister({ ...item, client });
        inputs.push({ ...item, client, containerPublicId: container.publicId });
      }
      for (const input of inputs) await registerProperty(input);
      // La conexión llegó a sus contenedores: esa es la cuenta del cliente.
      const { gtm } = await connections.status();
      if (gtm.state === 'connected' && gtm.email) rememberAccount(inputs[0]!.client, gtm.email);
      const saved = [];
      for (const [index, { alias }] of inputs.entries()) {
        context.operation.progress?.(index, inputs.length, 'Leyendo cómo está etiquetado');
        // Ya quedó registrada: si no se puede leer el contenedor, se dice y se sigue.
        const detected = await gtm_detect_tagging_style(alias).catch((error: unknown) => ({
          notReviewed: error instanceof AppError ? error.message : 'No se pudo leer el contenedor.',
        }));
        saved.push({ ...(await describeProperty(alias)), detected });
      }
      return { properties: saved };
    },
  });

  tool('gtm_update_property', {
    title: 'Editar una propiedad',
    description:
      'Cambia la dirección del sitio, la descripción o los estilos de etiquetado que admite. Si los roles ya están confirmados, la persona confirma el cambio de estilos en un diálogo. warnings avisa si lo publicado sigue cargando el SDK y ya no corresponde.',
    input: {
      propertyAlias: aliasParam,
      baseUrl: urlParam.optional(),
      description: z.string().max(300).optional(),
      taggingStyles: stylesParam.optional(),
    },
    access: 'local',
    idempotent: true,
    run: async ({ propertyAlias, ...patch }, context) => {
      const { ask } = context;
      if (patch.baseUrl) {
        await confirmSites(context, [patch.baseUrl]);
        await assertPublicHttpUrl(patch.baseUrl);
      }
      if (patch.taggingStyles) {
        const property = await getProperty(propertyAlias);
        const before = normalizeTaggingStyles(property.taggingStyles);
        const after = normalizeTaggingStyles(patch.taggingStyles);
        if (before.join() !== after.join() && (await getContainerRole(propertyAlias)).confirmed) {
          await ask({
            message: `Propiedad: ${dialogText(propertyAlias, 80)} (${containerLabel(property)})\nEstilos de hoy: ${stylesText(before)}\nEstilos nuevos: ${stylesText(after)}`,
            confirm: 'Cambiar los estilos de esta propiedad',
          });
        }
      }
      await updateProperty(propertyAlias, patch);
      return {
        ...(await describeProperty(propertyAlias)),
        warnings: patch.taggingStyles ? await publishedSdkWarnings([propertyAlias]) : [],
      };
    },
  });

  tool('gtm_rename_property', {
    title: 'Renombrar una propiedad',
    description: 'Cambia el nombre de la propiedad en el plugin. En GTM no cambia nada.',
    input: { propertyAlias: aliasParam, newAlias: z.string().trim().min(1).max(80) },
    access: 'local',
    run: async ({ propertyAlias, newAlias }) => {
      const { alias } = await renameProperty(propertyAlias, newAlias);
      return describeProperty(alias);
    },
  });

  tool('gtm_remove_property', {
    title: 'Quitar una propiedad',
    description:
      'Quita la propiedad del plugin; el contenedor no cambia. Conserva su ficha para volver a registrarla. Con forget borra también la ficha, los pendientes y las conexiones guardadas: úsalo solo si la persona lo pide así; ella lo confirma en un diálogo.',
    input: { propertyAlias: aliasParam, forget: z.boolean().optional() },
    access: 'local',
    destructive: true,
    allowRemoved: true,
    run: async ({ propertyAlias, forget }, { ask }) => {
      if (forget) {
        const property = await getProperty(propertyAlias);
        await ask({
          message:
            `Propiedad: ${dialogText(propertyAlias, 80)} (${containerLabel(property)})\n\n` +
            'Se borran de este equipo su ficha, sus pendientes y pruebas, las plataformas aceptadas, los contratos de eventos y los roles confirmados. No se puede deshacer.\n' +
            'El contenedor de Google Tag Manager no cambia. Se conserva qué elementos creó el plugin, por si lo registras otra vez.',
          confirm: 'Borrar los datos de esta propiedad',
        });
        await forgetProperty(propertyAlias);
      } else await setPropertyDisconnected(propertyAlias, true);
      return { removed: propertyAlias, notesKept: !forget };
    },
  });

  tool('gtm_get_container_roles', {
    title: 'Ver roles',
    description:
      'Muestra el rol de cada contenedor (builder construye los eventos; tracking los envía a las plataformas), su alcance, de quién recibe y los conflictos.',
    input: { client: z.string().max(80).optional() },
    access: 'read',
    run: async ({ client }) => {
      const roles = await listContainerRoles(client);
      return {
        roles: roles.map((item) => ({ ...item, scopeText: describeScopeText(item.scope) })),
        conflicts: findBuilderConflicts(roles),
      };
    },
  });

  tool('gtm_detect_container_roles', {
    title: 'Detectar contenedores en el sitio',
    description:
      'Abre de 1 a 6 páginas y sugiere el rol de cada contenedor que carga. Es una sugerencia: la persona confirma.',
    input: { client: z.string().trim().min(1).max(80), urls: z.array(urlParam).min(1).max(6) },
    access: 'read',
    run: async ({ client, urls }, context) => {
      const { operation } = context;
      await confirmSites(context, urls);
      for (const url of urls) await assertPublicHttpUrl(url);
      return withCancellableBrowser('validation', operation.signal, () =>
        detectContainerRoles(client, urls, operation)
      );
    },
  });

  tool('gtm_confirm_container_roles', {
    title: 'Confirmar roles',
    description:
      'Guarda el rol de uno o varios contenedores después de que la persona lo confirme en un diálogo, que cubre también la primera escritura en los que el plugin gestiona. Manda juntos todos los que haya que confirmar. roles: builder, tracking, los dos, o [] si el plugin no lo gestiona. Un contenedor tracking indica en receivesFrom de qué constructores recibe. taggingStyles define cómo se construyen sus eventos. warnings avisa si lo publicado sigue cargando el SDK y ya no corresponde.',
    input: {
      containers: z
        .array(
          z.strictObject({
            propertyAlias: aliasParam,
            roles: z.array(z.enum(['builder', 'tracking'])).max(2),
            scope: scopeParam.optional(),
            receivesFrom: z.array(aliasParam).max(10).optional(),
            taggingStyles: stylesParam.optional(),
          })
        )
        .min(1)
        .max(10),
    },
    access: 'local',
    idempotent: true,
    run: async ({ containers }, { ask, email, signal }) => {
      const aliases = containers.map((item) => item.propertyAlias);
      if (new Set(aliases).size !== aliases.length)
        throw new AppError('VALIDATION_ERROR', 'Hay una propiedad repetida en la lista.');
      const properties = await Promise.all(aliases.map(assertConnected));
      const items = containers.map(({ propertyAlias, taggingStyles: _styles, ...input }) => ({
        alias: propertyAlias,
        input,
      }));
      const { scopes } = await planContainerRoles(items);
      const by = await email();
      // Con un rol el plugin va a escribir ahí: ese permiso se pide ahora, no en otro diálogo después.
      const toConfirm = properties.filter(
        (property, index) => containers[index]!.roles.length > 0 && !isWriteConfirmed(property, by)
      );
      for (const property of toConfirm) await assertNotedContainer(property);
      // El host que se confirma pasa a abrirse sin preguntar: va en su propia línea, que no se recorta. Puede
      // salir de una nota editada a mano aunque no se pida cambiar el alcance.
      const newHosts = await Promise.all(
        containers.map(async (_item, index) => {
          const host = scopes[index]!.host?.replace(/^\*\./, '');
          return host && !(await isOwnHost(host)) ? host : null;
        })
      );
      const blocks = containers.map(({ propertyAlias, taggingStyles, ...input }, index) => {
        const property = properties[index]!;
        const styles = taggingStyles ?? property.taggingStyles;
        const scope = scopes[index]!;
        const where = `${dialogText(describeScopeText(scope), 300)}${input.scope ? '' : ' (el mismo que tiene hoy)'}`;
        return [
          `Propiedad: ${dialogText(propertyAlias, 80)} (${containerLabel(property)})`,
          `Rol: ${input.roles.map((role) => ROLE[role]).join(' y ') || 'no lo gestiona el plugin'}`,
          `Alcance: ${where}`,
          ...(newHosts[index]
            ? [
                `El navegador del plugin abrirá sin preguntar: ${dialogText(newHosts[index]!, 260)}${isPublicSuffix(newHosts[index]!) ? '' : ' y sus subdominios'}`,
              ]
            : []),
          ...(input.receivesFrom?.length
            ? [`Recibe eventos de: ${input.receivesFrom.map((alias) => dialogText(alias, 80)).join(', ')}`]
            : []),
          ...(input.roles.includes('builder') || taggingStyles ? [`Estilos: ${stylesText(styles)}`] : []),
          ...(toConfirm.includes(property)
            ? [`Cuenta de GTM: ${property.accountId}`, 'El plugin podrá modificar su workspace.']
            : []),
        ].join('\n');
      });
      const isOne = toConfirm.length === 1;
      await ask({
        message: [
          containers.length > 1 ? '¿Guardar los roles de estos contenedores?' : '¿Guardar el rol de este contenedor?',
          ...blocks,
          ...(toConfirm.length > 0
            ? [`Tu cuenta de Google: ${by}\nLos cambios quedan en el workspace. Nada se publica sin ti.`]
            : []),
        ].join('\n\n'),
        confirm:
          toConfirm.length === 0
            ? 'Los datos son correctos'
            : `Los datos son correctos y puedes modificar ${isOne ? 'su workspace' : 'sus workspaces'}`,
      });
      // Otra sesión pudo confirmar roles mientras el diálogo estaba abierto: se vuelve a validar antes de guardar.
      await withProcessLock('container-roles', async () => (await planContainerRoles(items)).save(by), { signal });
      for (const property of toConfirm) confirmWrites(property, by);
      const saved = [];
      for (const [index, { propertyAlias, taggingStyles }] of containers.entries()) {
        if (taggingStyles) await updateProperty(propertyAlias, { taggingStyles });
        saved.push({
          ...(await getContainerRole(propertyAlias)),
          taggingStyles: taggingStyles ?? properties[index]!.taggingStyles,
        });
      }
      return { containers: saved, warnings: await publishedSdkWarnings(aliases) };
    },
  });
}
