/** Instalar, actualizar y migrar el SDK en el workspace normal. Nunca publica. */
import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

vi.mock('../src/stape/gateway.js', async () => (await import('./helpers/fake-gtm.js')).gatewayMock());

import { setSdkReleaseForTests } from '../src/config/sdk-release.js';
import { AGENT_FOLDER_NAME, listAgentManagedEntities } from '../src/gtm/attribution.js';
import { getProperty, updateProperty } from '../src/gtm/client.js';
import { setContainerRole } from '../src/gtm/container-roles.js';
import { TRACKING_SDK_INSTALL_MARKER } from '../src/gtm/mappers.js';
import { getSdkRoleBlockReason, publishedSdkWarnings } from '../src/gtm/tracking-sdk-hub.js';
import {
  buildTrackingSdkTagHtml,
  installTrackingSdk,
  readSdkInstallation,
  replaceTrackingSdk,
  TRACKING_SDK_TAG_NAME,
} from '../src/gtm/tracking-sdk-install.js';
import { validateCustomHTML } from '../src/security/validator.js';
import { fakeGtm, registerTestProperty, type FakeContainer, type Tag } from './helpers/fake-gtm.js';

const ALIAS = 'sitio';
const EMAIL = 'persona@ejemplo.com';
const BYTES = 'contenido-del-sdk';
const integrityOf = (text: string) => `sha384-${createHash('sha384').update(text).digest('base64')}`;
const RELEASE = {
  repository: 'prueba/sdk',
  commit: 'a'.repeat(40),
  version: '2.0.0',
  file: 'tracking-sdk.min.js',
  integrity: integrityOf(BYTES),
};
const URL_OK =
  'https://cdn.jsdelivr.net/gh/prueba/sdk@aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/sdk/releases/2.0.0/tracking-sdk.min.js';
const URL_OLD =
  'https://cdn.jsdelivr.net/gh/prueba/sdk@aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/sdk/releases/1.0.0/tracking-sdk.min.js';
const URL_WORKER = 'https://cdn.ejemplo.com/sdk/v1/tracking-sdk.js';

const htmlOf = (tag: Tag | undefined) => tag?.parameter?.find((item) => item.key === 'html')?.value ?? '';
const sdkTag = (url: string, extra: Partial<Tag> = {}): Tag => ({
  name: TRACKING_SDK_TAG_NAME,
  type: 'html',
  parameter: [{ type: 'template', key: 'html', value: buildTrackingSdkTagHtml({ url, integrity: RELEASE.integrity }) }],
  firingTriggerId: ['900'],
  ...extra,
});

let container: FakeContainer;
let ws: string;
let download: Mock<() => Promise<Response>>;

beforeEach(async () => {
  fakeGtm.reset();
  setSdkReleaseForTests(RELEASE);
  download = vi.fn(async () => new Response(BYTES));
  vi.stubGlobal('fetch', download);
  container = await registerTestProperty(ALIAS);
  ws = container.workspace().workspaceId;
  await setContainerRole(ALIAS, { roles: ['builder'] }, EMAIL);
});

afterEach(() => {
  setSdkReleaseForTests(null);
  vi.unstubAllGlobals();
});

describe('buildTrackingSdkTagHtml', () => {
  const html = buildTrackingSdkTagHtml({ url: URL_OK, integrity: RELEASE.integrity });

  it('lleva la marca en la primera línea y el script en la segunda, con versión exacta e integridad', () => {
    const [marker, script, ...rest] = html.split('\n');
    expect(marker).toMatch(/^<!-- .* -->$/);
    expect(marker).toContain(TRACKING_SDK_INSTALL_MARKER);
    expect(script).toMatch(/^<script>.*<\/script>$/);
    expect(rest).toEqual([]);
    expect(html).toContain(`e.src="${URL_OK}"`);
    expect(html).toContain(`e.integrity="${RELEASE.integrity}"`);
    expect(html).toContain('e.crossOrigin="anonymous"');
  });

  it('define el buzón con los tres métodos que encolan y avisa a los 5 s si el SDK no llegó', () => {
    for (const text of ['registerEvent:', 'track:', 'ecommerce:', 'window.trackerQueue', '},5000)', 'console.warn'])
      expect(html).toContain(text);
  });

  it('anota los clics y envíos anteriores a la carga del SDK, con tope, y deja de hacerlo cuando llega', () => {
    for (const text of [
      '["early",e.type,e.target,location.pathname,Date.now()]',
      'n++<20',
      'addEventListener("click",h,!0)',
      'addEventListener("submit",h,!0)',
      'removeEventListener("click",h,!0)',
    ])
      expect(html).toContain(text);
  });

  it('pasa el validador de HTML personalizado', () => {
    expect(validateCustomHTML(html)).toMatchObject({ valid: true, errors: [] });
  });
});

describe('installTrackingSdk', () => {
  it('sin paquete publicado no escribe nada en GTM', async () => {
    setSdkReleaseForTests({ ...RELEASE, commit: null });
    await expect(installTrackingSdk(ALIAS, ws)).rejects.toMatchObject({ code: 'CONFIG_ERROR' });
    expect(fakeGtm.writes()).toEqual([]);
  });

  it.each([
    ['otro contenido', () => Promise.resolve(new Response('otro'))],
    ['404', () => Promise.resolve(new Response('', { status: 404 }))],
    ['red caída', () => Promise.reject(new Error('sin red'))],
  ])('si jsDelivr responde con %s no escribe nada en GTM', async (_name, answer) => {
    download.mockImplementation(answer);
    await expect(installTrackingSdk(ALIAS, ws)).rejects.toMatchObject({ code: 'CONFIG_ERROR' });
    expect(fakeGtm.writes()).toEqual([]);
  });

  it('crea el tag con el trigger de inicialización que ya existe, lo registra y lo guarda en la carpeta del agente', async () => {
    const init = container.addTrigger({ name: 'Initialization - All Pages', type: 'init' });
    const result = await installTrackingSdk(ALIAS, ws);

    const tag = container.findTag(TRACKING_SDK_TAG_NAME)!;
    expect(result).toEqual({ state: 'current', url: URL_OK, version: '2.0.0', tagId: tag.tagId, changed: true });
    expect(tag).toMatchObject({ type: 'html', firingTriggerId: [init.triggerId] });
    expect(htmlOf(tag)).toBe(buildTrackingSdkTagHtml({ url: URL_OK, integrity: RELEASE.integrity }));
    expect(container.workspace().trigger).toHaveLength(1);
    expect(tag.parentFolderId).toBe(
      container.workspace().folder.find((folder) => folder.name === AGENT_FOLDER_NAME)?.folderId
    );
    expect((await getProperty(ALIAS)).trackingSdkTagId).toBe(tag.tagId);
    expect(await listAgentManagedEntities(ALIAS)).toEqual([{ gtmEntityId: tag.tagId, entityType: 'tag' }]);
  });

  it('sin trigger de inicialización lo crea y lo usa; uno con filtros no sirve', async () => {
    container.addTrigger({ name: 'Init filtrado', type: 'init', filter: [{ type: 'equals', parameter: [] }] });
    await installTrackingSdk(ALIAS, ws);
    const created = container.workspace().trigger.find((trigger) => trigger.name === 'Initialization - All Pages')!;
    expect(created.type).toBe('INIT');
    expect(container.findTag(TRACKING_SDK_TAG_NAME)?.firingTriggerId).toEqual([created.triggerId]);
  });

  it('nunca publica ni crea versiones', async () => {
    await installTrackingSdk(ALIAS, ws);
    expect(container.versions).toEqual([]);
    expect(container.liveVersionId).toBeNull();
    expect(fakeGtm.calls.some((call) => /publish|createVersion|set_latest/i.test(call.action))).toBe(false);
  });

  it('repetirla no duplica ni reescribe nada', async () => {
    const first = await installTrackingSdk(ALIAS, ws);
    fakeGtm.calls = [];
    expect(await installTrackingSdk(ALIAS, ws)).toEqual({ ...first, changed: false });
    expect(fakeGtm.writes()).toEqual([]);
  });

  it('reconoce el tag aunque lo hayan renombrado', async () => {
    const tag = container.addTag(sdkTag(URL_OK, { name: 'Renombrada a mano' }));
    expect(await installTrackingSdk(ALIAS, ws)).toMatchObject({ state: 'current', tagId: tag.tagId, changed: false });
    expect(fakeGtm.writes()).toEqual([]);
  });

  it('un tag HTML sin relación nunca se confunde con el SDK ni se modifica', async () => {
    const other = container.addTag({
      name: 'Chat del sitio',
      type: 'html',
      parameter: [{ type: 'template', key: 'html', value: '<script>chat()</script>' }],
    });
    const before = structuredClone(other);
    const result = await installTrackingSdk(ALIAS, ws);
    expect(result.tagId).not.toBe(other.tagId);
    expect(container.findTag('Chat del sitio')).toEqual(before);
  });

  it.each([
    ['otra versión', URL_OLD, 'other-version'],
    ['otro origen', URL_WORKER, 'other-origin'],
  ])('si ya carga %s lo informa y no lo toca', async (_name, url, state) => {
    container.addTag(sdkTag(url));
    expect(await installTrackingSdk(ALIAS, ws)).toMatchObject({ state, url, changed: false });
    expect(fakeGtm.writes()).toEqual([]);
  });

  it('con un tag en pausa o repetido falla sin escribir', async () => {
    container.addTag(sdkTag(URL_OK, { paused: true }));
    await expect(installTrackingSdk(ALIAS, ws)).rejects.toThrow(/en pausa/);
    container.addTag(sdkTag(URL_OK, { name: 'SDK 1' }));
    container.addTag(sdkTag(URL_OLD, { name: 'SDK 2' }));
    await expect(installTrackingSdk(ALIAS, ws)).rejects.toThrow(/más de un.* carga el SDK/);
    expect(fakeGtm.writes()).toEqual([]);
  });

  it('si GTM falla al crear el tag, el error llega y no queda registrado', async () => {
    container.addTrigger({ name: 'Initialization - All Pages', type: 'init' });
    fakeGtm.fail('gtm_tag_write.create', '403 Forbidden');
    await expect(installTrackingSdk(ALIAS, ws)).rejects.toMatchObject({ code: 'GTM_PERMISSION_DENIED' });
    expect((await getProperty(ALIAS)).trackingSdkTagId).toBeNull();
    expect(await listAgentManagedEntities(ALIAS)).toEqual([]);
  });
});

describe('replaceTrackingSdk', () => {
  it('actualiza otra versión propia: cambia solo el HTML y conserva nombre, trigger y carpeta', async () => {
    const folder = container.addFolder('Mis tags');
    const tag = container.addTag(sdkTag(URL_OLD, { name: 'Mi SDK', parentFolderId: folder.folderId, notes: 'nota' }));
    expect(await replaceTrackingSdk(ALIAS, ws, 'update')).toMatchObject({
      state: 'current',
      version: '2.0.0',
      tagId: tag.tagId,
      changed: true,
    });
    const updated = container.findTag('Mi SDK')!;
    expect(updated).toMatchObject({
      tagId: tag.tagId,
      firingTriggerId: ['900'],
      parentFolderId: folder.folderId,
      notes: 'nota',
    });
    expect(htmlOf(updated)).toContain(URL_OK);
    expect(container.workspace().tag).toHaveLength(1);
  });

  it('actualizar nunca cambia un SDK de otro origen: eso es una migración', async () => {
    container.addTag(sdkTag(URL_WORKER));
    await expect(replaceTrackingSdk(ALIAS, ws, 'update')).rejects.toThrow(/migración/);
    expect(fakeGtm.writes()).toEqual([]);

    expect(await replaceTrackingSdk(ALIAS, ws, 'migrate')).toMatchObject({
      state: 'current',
      url: URL_OK,
      changed: true,
    });
    expect(container.workspace().tag).toHaveLength(1);
  });

  it('migrar un SDK que ya usa jsDelivr se rechaza', async () => {
    container.addTag(sdkTag(URL_OLD));
    await expect(replaceTrackingSdk(ALIAS, ws, 'migrate')).rejects.toThrow(/solo hace falta actualizar/);
    expect(fakeGtm.writes()).toEqual([]);
  });

  it('la versión actual sin la huella se vuelve a escribir', async () => {
    const tag = container.addTag(
      sdkTag(URL_OK, { parameter: [{ key: 'html', value: `<script src="${URL_OK}"></script>` }] })
    );
    expect(readSdkInstallation([tag]).state).toBe('other-version');
    expect(await replaceTrackingSdk(ALIAS, ws, 'update')).toMatchObject({ state: 'current', changed: true });
    expect(await replaceTrackingSdk(ALIAS, ws, 'update')).toMatchObject({ state: 'current', changed: false });
  });

  it('con la versión actual no hace nada; sin SDK o repetido falla', async () => {
    await expect(replaceTrackingSdk(ALIAS, ws, 'update')).rejects.toThrow(/no tiene el SDK activo/);
    container.addTag(sdkTag(URL_OK));
    expect(await replaceTrackingSdk(ALIAS, ws, 'update')).toMatchObject({ state: 'current', changed: false });
    container.addTag(sdkTag(URL_OLD, { name: 'SDK 2' }));
    await expect(replaceTrackingSdk(ALIAS, ws, 'update')).rejects.toThrow(/más de un.* carga el SDK/);
    expect(fakeGtm.writes()).toEqual([]);
  });

  it('si el archivo publicado no coincide, el tag queda como estaba', async () => {
    const tag = container.addTag(sdkTag(URL_OLD));
    download.mockResolvedValue(new Response('otro'));
    await expect(replaceTrackingSdk(ALIAS, ws, 'update')).rejects.toMatchObject({ code: 'CONFIG_ERROR' });
    expect(htmlOf(container.findTag(tag.name!))).toContain(URL_OLD);
  });
});

describe('readSdkInstallation', () => {
  it('sin tags o solo con uno en pausa informa que falta', () => {
    expect(readSdkInstallation([]).state).toBe('missing');
    expect(readSdkInstallation([sdkTag(URL_OK, { paused: true })]).state).toBe('missing');
  });
});

describe('dónde no va el SDK', () => {
  const HUB = 'distribuidor';
  let hub: FakeContainer;

  beforeEach(async () => {
    hub = await registerTestProperty(HUB);
    await setContainerRole(HUB, { roles: ['tracking'], receivesFrom: [ALIAS] }, EMAIL);
    fakeGtm.calls = [];
  });

  it.each([
    ['distribuidor', { roles: ['tracking' as const] }, 'not-needed-hub'],
    ['no gestionado', { roles: [] }, 'not-managed'],
    ['sin confirmar', { roles: null }, 'role-not-confirmed'],
  ])('%s: no instala ni actualiza, y no llama a GTM', async (_name, role, status) => {
    await setContainerRole(HUB, role, EMAIL);
    await expect(installTrackingSdk(HUB, '1')).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    await expect(replaceTrackingSdk(HUB, '1', 'migrate')).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    expect(await getSdkRoleBlockReason(HUB)).toBe(status);
    expect(fakeGtm.calls).toEqual([]);
  });

  it('constructor que solo usa tags nativos: tampoco', async () => {
    await updateProperty(ALIAS, { taggingStyles: ['native'] });
    await expect(installTrackingSdk(ALIAS, ws)).rejects.toThrow(/solo .* nativ[ao]s de GTM/);
    expect(await getSdkRoleBlockReason(ALIAS)).toBe('not-needed');
    expect(fakeGtm.calls).toEqual([]);
    await updateProperty(ALIAS, { taggingStyles: ['sdk', 'native'] });
    expect(await getSdkRoleBlockReason(ALIAS)).toBeNull();
  });

  it('avisa si un distribuidor ya lo tiene publicado, y deja de avisar cuando sale de la versión publicada', async () => {
    hub.addTag(sdkTag(URL_WORKER));
    container.addTag(sdkTag(URL_OK));
    container.publishWorkspace();
    expect(await publishedSdkWarnings([ALIAS, HUB])).toEqual([]);

    hub.publishWorkspace();
    expect(await publishedSdkWarnings([ALIAS, HUB])).toEqual([
      expect.stringMatching(/^"distribuidor" sigue cargando el SDK/),
    ]);

    hub.workspace().tag = [];
    hub.publishWorkspace('Sin SDK');
    expect(await publishedSdkWarnings([HUB])).toEqual([]);
    expect(fakeGtm.writes()).toEqual([]);
  });

  it('si no se puede leer lo publicado, lo dice; sin roles confirmados no avisa', async () => {
    hub.addTag(sdkTag(URL_WORKER));
    hub.publishWorkspace();
    fakeGtm.fail('gtm_version_read.live', '403 Forbidden', 20);
    expect(await publishedSdkWarnings([HUB])).toEqual([
      expect.stringMatching(/^No se pudo leer lo publicado en "distribuidor"/),
    ]);
    await setContainerRole(HUB, { roles: null }, EMAIL);
    expect(await publishedSdkWarnings([HUB])).toEqual([]);
  });
});
