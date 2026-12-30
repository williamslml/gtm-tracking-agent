/** Aviso del plugin: qué propiedades publican una versión anterior del SDK. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/stape/gateway.js', async () => (await import('./helpers/fake-gtm.js')).gatewayMock());

import { latestSdkVersion, newsBetween, sdkNews, type SdkNews } from '../src/config/sdk-changelog.js';
import { compareVersions, setSdkReleaseForTests } from '../src/config/sdk-release.js';
import { setContainerRole } from '../src/gtm/container-roles.js';
import { listSdkUpdates } from '../src/gtm/sdk-updates.js';
import { buildTrackingSdkTagHtml, replaceTrackingSdk, TRACKING_SDK_TAG_NAME } from '../src/gtm/tracking-sdk-install.js';
import { updatePropertyState } from '../src/store/state.js';
import { fakeGtm, registerTestProperty } from './helpers/fake-gtm.js';

type Announce = (release: object, changelog: object) => { tag: string; title: string; notes: string; commit: string };
const { announcement } = (await import(new URL('../../scripts/announce-sdk.mjs', import.meta.url).href)) as {
  announcement: Announce;
};

const RELEASE = {
  repository: 'prueba/sdk',
  commit: 'a'.repeat(40),
  version: '2.3.0',
  file: 'tracking-sdk.min.js',
  integrity: 'sha384-x',
};
const urlOf = (version: string) =>
  `https://cdn.jsdelivr.net/gh/prueba/sdk@${'b'.repeat(40)}/sdk/releases/${version}/tracking-sdk.min.js`;
const tagOf = (url: string) => ({
  name: TRACKING_SDK_TAG_NAME,
  type: 'html',
  parameter: [{ type: 'template', key: 'html', value: buildTrackingSdkTagHtml({ url, integrity: 'sha384-x' }) }],
  firingTriggerId: ['900'],
});
const remote = (...versions: string[]) =>
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(JSON.stringify({ versions: versions.map((version) => ({ version })) })))
  );

async function site(alias: string, url: string | null) {
  const container = await registerTestProperty(alias, { baseUrl: `https://${alias}.test` });
  await setContainerRole(alias, { roles: ['builder'] }, 'persona@ejemplo.com');
  if (url) container.addTag(tagOf(url));
  container.publishWorkspace();
  return container;
}

beforeEach(() => {
  fakeGtm.reset();
  setSdkReleaseForTests(RELEASE);
  remote('2.3.0');
});
afterEach(() => {
  setSdkReleaseForTests(null);
  vi.unstubAllGlobals();
});

describe('novedades', () => {
  const news: SdkNews[] = [
    { version: '2.10.0', level: 'optional', note: 'd' },
    { version: '2.9.0', level: 'recommended', note: 'c' },
    { version: '2.2.0', level: 'optional', note: 'b' },
    { version: '2.1.0', level: 'recommended', note: 'a' },
  ];

  it('compara números, no texto', () => {
    expect(['2.10.0', '2.9.1', '2.9.0', '10.0.0'].sort(compareVersions)).toEqual([
      '2.9.0',
      '2.9.1',
      '2.10.0',
      '10.0.0',
    ]);
  });

  it('es recomendada si lo es alguna versión intermedia, y no cuenta las que el sitio ya tiene', () => {
    expect(newsBetween('2.1.0', '2.10.0', news)).toEqual({ level: 'recommended', reasons: ['c'] });
    expect(newsBetween('2.1.0', '2.2.0', news)).toEqual({ level: 'optional', reasons: ['b'] });
    expect(newsBetween('2.9.0', '2.10.0', news)).toEqual({ level: 'optional', reasons: ['d'] });
  });

  it('la lista real va de la más nueva a la más vieja', () => {
    const versions = sdkNews().map(({ version }) => version);
    expect(versions).toEqual([...versions].sort(compareVersions).reverse());
  });

  it('una lista de GitHub rota o inaccesible es «no se pudo saber»', async () => {
    const answers = [
      new Response('x'),
      new Response('{"versions":[{"version":"latest"}]}'),
      new Response(null, { status: 404 }),
    ];
    for (const answer of answers) expect(await latestSdkVersion(async () => answer)).toBeNull();
    expect(await latestSdkVersion(async () => Promise.reject(new Error('red')))).toBeNull();
  });
});

describe('listSdkUpdates', () => {
  it('separa las atrasadas, las que están al día y las que no usan el SDK del plugin', async () => {
    await site('opcional', urlOf('2.2.9'));
    await site('atrasada', urlOf('2.2.0'));
    await site('al-dia', urlOf('2.3.0'));
    await site('propio', 'https://cdn.ejemplo.com/tracking-sdk.js');
    await site('sin-sdk', null);
    const result = await listSdkUpdates(undefined, {});
    expect(result.updates.map(({ propertyAlias }) => propertyAlias).sort()).toEqual(['atrasada', 'opcional']);
    expect(result.updates[0]).toMatchObject({
      available: '2.3.0',
      level: 'recommended',
      announce: true,
      readyInWorkspace: false,
      blocked: null,
    });
    expect(result.updates[0]!.reasons).toHaveLength(1);
    expect(result).toMatchObject({ upToDate: ['al-dia'], notChecked: [], pluginOutdated: false });
    expect(result.notUsed.sort()).toEqual(['propio', 'sin-sdk']);
  });

  it('la versión actual sin comprobar su integridad se ofrece para corregir', async () => {
    const html = `<script src="${urlOf('2.3.0')}"></script>`;
    const container = await registerTestProperty('sin-sri', { baseUrl: 'https://sin-sri.test' });
    await setContainerRole('sin-sri', { roles: ['builder'] }, 'persona@ejemplo.com');
    container.addTag({ ...tagOf(urlOf('2.3.0')), parameter: [{ type: 'template', key: 'html', value: html }] });
    container.publishWorkspace();
    const { updates, upToDate } = await listSdkUpdates('sin-sri', {});
    expect(upToDate).toEqual([]);
    expect(updates[0]).toMatchObject({ published: '2.3.0', available: '2.3.0', level: 'recommended', announce: true });
    expect(updates[0]!.reasons[0]).toMatch(/sin comprobar/);
  });

  it('una recomendada se avisa siempre; una opcional, una vez por versión', async () => {
    await site('sitio', urlOf('2.2.0'));
    for (let i = 0; i < 2; i++)
      expect((await listSdkUpdates('sitio', {})).updates[0]).toMatchObject({ level: 'recommended', announce: true });

    setSdkReleaseForTests({ ...RELEASE, version: '2.2.0' });
    await site('otro', urlOf('2.1.1'));
    const announced = async (alias?: string) =>
      (await listSdkUpdates(alias, {})).updates.find((item) => item.propertyAlias === 'otro')!.announce;
    expect(await announced()).toBe(true);
    expect(await announced('otro')).toBe(true);
    expect(await announced('otro')).toBe(false);
    expect(await announced()).toBe(true);
  });

  it('dice si la versión nueva ya está en el workspace y si el plugin no puede actualizarla', async () => {
    const container = await site('sitio', urlOf('2.2.0'));
    const { workspaceId, tag } = container.workspace();
    updatePropertyState('sitio', (state) => void (state.activeWorkspaceId = workspaceId));
    Object.assign(
      tag[0]!,
      tagOf(`https://cdn.jsdelivr.net/gh/prueba/sdk@${'a'.repeat(40)}/sdk/releases/2.3.0/tracking-sdk.min.js`)
    );
    expect((await listSdkUpdates('sitio', {})).updates[0]).toMatchObject({ readyInWorkspace: true, blocked: null });
    await setContainerRole('sitio', { roles: ['tracking'] }, 'persona@ejemplo.com');
    expect((await listSdkUpdates('sitio', {})).updates[0]!.blocked).toEqual(expect.any(String));
  });

  it('avisa si el plugin quedó atrás, y no baja de versión un sitio más nuevo', async () => {
    remote('2.4.0', '2.3.0');
    const container = await site('sitio', urlOf('2.4.0'));
    expect(await listSdkUpdates('sitio', {})).toMatchObject({ pluginOutdated: true, updates: [], upToDate: ['sitio'] });
    await expect(replaceTrackingSdk('sitio', container.workspace().workspaceId, 'update')).rejects.toThrow(
      /2\.4\.0.*Actualiza el plugin/
    );
  });
});

describe('anuncio en GitHub', () => {
  const list = {
    guide: 'https://ejemplo.com/guia',
    versions: [{ version: '2.3.0', level: 'recommended', note: 'Evita perder clics.' }],
  };

  it('lleva el nivel, el motivo y la dirección exacta con su huella', () => {
    const { tag, title, notes, commit } = announcement(RELEASE, list);
    expect({ tag, title, commit }).toEqual({ tag: 'sdk-v2.3.0', title: 'SDK 2.3.0', commit: RELEASE.commit });
    for (const text of [
      'Actualización recomendada',
      'Evita perder clics.',
      list.guide,
      `@${RELEASE.commit}/sdk/releases/2.3.0/`,
      RELEASE.integrity,
    ])
      expect(notes).toContain(text);
  });

  it('no anuncia una versión sin publicar ni una sin novedad', () => {
    expect(() => announcement({ ...RELEASE, commit: null }, list)).toThrow(/todavía no está publicada/);
    expect(() => announcement({ ...RELEASE, version: '2.5.0' }, list)).toThrow(/changelog/);
  });
});
