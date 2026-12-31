/** Propiedades en las notas y en el estado local: registrar, renombrar, quitar y olvidar. */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/stape/gateway.js', async () => (await import('./helpers/fake-gtm.js')).gatewayMock());

import { readDescriptions, saveDescription } from '../src/catalog/descriptions.js';
import { changeWatchlist, readWatchlist } from '../src/ga4/watchlist.js';
import { computePublishSplit } from '../src/approval/publish-split.js';
import { listAgentManagedEntities, recordAgentEntity } from '../src/gtm/attribution.js';
import {
  confirmWrites,
  findPropertyByGtmLocation,
  forgetProperty,
  getProperty,
  isWriteConfirmed,
  listProperties,
  registerProperty,
  renameProperty,
  resolveContainerPublicId,
  setActiveWorkspace,
  setGa4Link,
  setPropertyDisconnected,
  updateProperty,
} from '../src/gtm/client.js';
import { getContainerRole, setContainerRole } from '../src/gtm/container-roles.js';
import { recordEventContract } from '../src/gtm/contracts.js';
import { registerPendingItem } from '../src/gtm/pending-items.js';
import { getActivePlatformConsent, grantPlatformConsent } from '../src/gtm/platform-consents.js';
import { setTagPlacementPolicy } from '../src/gtm/tag-placement-policy.js';
import { clientPath } from '../src/store/notes.js';
import { readState, updateState } from '../src/store/state.js';
import { fakeGtm, registerTestProperty } from './helpers/fake-gtm.js';

const EMAIL = 'persona@ejemplo.com';
const REJECTED = { code: 'VALIDATION_ERROR' };
const register = (alias: string, containerId: string, client = 'Cliente') =>
  registerProperty({
    alias,
    client,
    accountId: '100',
    containerId,
    containerPublicId: `GTM-${containerId}`,
    baseUrl: `https://${alias}.test`,
  });

beforeEach(() => fakeGtm.reset());

/** Una fila de cada dato que depende de la propiedad, para `alias` y para `otra`. */
async function fill(alias: string): Promise<void> {
  await register(alias, '201');
  await register('otra', '202');
  await setTagPlacementPolicy(
    { mode: 'split_by_type', pairs: [{ customHtmlProperty: alias, listenerProperty: 'otra' }] },
    EMAIL
  );
  await setGa4Link(alias, { ga4PropertyId: '555', measurementId: 'G-TEST', timezone: 'America/Lima' });
  await setActiveWorkspace(alias, '7');
  confirmWrites(await getProperty(alias), EMAIL);
  for (const name of [alias, 'otra']) {
    await registerPendingItem(
      name,
      '7',
      { entityType: 'tag', entityId: '1', entityName: 'Compra' },
      { baseUrl: 'https://sitio.test', interactions: [], expectedEvent: 'purchase' }
    );
    await recordAgentEntity(name, 'tag', '1');
    await grantPlatformConsent({ propertyAlias: name, platform: 'meta', platformId: '123', consentedBy: EMAIL });
  }
  await recordEventContract({
    eventName: 'compra',
    emitterProperty: alias,
    receiverProperty: 'otra',
    parametersSchema: {},
    mechanism: 'dataLayer',
  });
  updateState((state) => {
    for (const propertyAlias of [alias, 'otra'])
      state.rejections.push({
        propertyAlias,
        workspaceId: '7',
        rejectedBy: EMAIL,
        rejectedAt: '2026-01-01T00:00:00.000Z',
        note: null,
      });
  });
  fakeGtm.calls = [];
}

describe('registerProperty', () => {
  it('guarda la propiedad en la nota del cliente y la devuelve completa', async () => {
    const saved = await register('tienda', '201');
    expect(saved).toMatchObject({
      alias: 'tienda',
      client: 'Cliente',
      accountId: '100',
      containerId: '201',
      containerPublicId: 'GTM-201',
      taggingStyles: ['sdk'],
      disconnected: false,
    });
    expect(readFileSync(clientPath('Cliente', 'containers.md'), 'utf8')).toContain('## tienda');
    expect(await findPropertyByGtmLocation('100', '201')).toEqual(saved);
    expect(await findPropertyByGtmLocation('100', '999')).toBeNull();
  });

  it('repetirla conserva roles, GA4 y estilos, y vuelve a conectar una que se quitó', async () => {
    await register('tienda', '201');
    await updateProperty('tienda', { taggingStyles: ['native'], description: 'Principal' });
    await setGa4Link('tienda', { ga4PropertyId: '555', measurementId: 'G-TEST', timezone: 'America/Lima' });
    await setContainerRole('tienda', { roles: ['builder'] }, EMAIL);
    await setPropertyDisconnected('tienda', true);

    const again = await register('tienda', '201');
    expect(again).toMatchObject({
      taggingStyles: ['native'],
      description: 'Principal',
      ga4PropertyId: '555',
      disconnected: false,
    });
    expect(await getContainerRole('tienda')).toMatchObject({ roles: ['builder'], confirmed: true });
    expect(await listProperties()).toHaveLength(1);
  });

  it('rechaza un contenedor ya registrado con otro nombre, también si esa propiedad se quitó', async () => {
    await register('tienda', '201');
    await expect(register('copia', '201')).rejects.toThrow(/ya está registrado como "tienda"/);
    await setPropertyDisconnected('tienda', true);
    await expect(register('copia', '201')).rejects.toThrow(/ya está registrado como "tienda"/);
  });

  it('rechaza un nombre que ya usa otro contenedor u otro cliente', async () => {
    await register('tienda', '201');
    await expect(register('tienda', '202')).rejects.toMatchObject(REJECTED);
    await expect(register('tienda', '201', 'Otro')).rejects.toMatchObject(REJECTED);
    expect(await listProperties()).toHaveLength(1);
  });

  it('rechaza nombres que romperían la nota o saldrían de la carpeta del cliente', async () => {
    for (const alias of ['', '   ', 'a|b', 'a,b', 'a\nb', '# a'])
      await expect(register(alias, '201')).rejects.toMatchObject(REJECTED);
    for (const client of ['', '..', 'a/b', 'C:\\x', 'con', '.oculto'])
      await expect(register('tienda', '201', client)).rejects.toMatchObject(REJECTED);
    expect(await listProperties({ includeDisconnected: true })).toEqual([]);
  });

  it('usa lo que la persona corrige en la nota y avisa si un dato no es válido', async () => {
    await register('tienda', '201');
    const file = clientPath('Cliente', 'containers.md');
    const text = readFileSync(file, 'utf8');
    writeFileSync(file, text.replace('https://tienda.test', 'https://nueva.test'));
    expect((await getProperty('tienda')).baseUrl).toBe('https://nueva.test');
    writeFileSync(file, text.replace(/\| ID interno \| 201 \|/, '| ID interno | abc |'));
    await expect(getProperty('tienda')).rejects.toMatchObject(REJECTED);
  });
});

describe('quitar y actualizar', () => {
  it('quitarla la saca del listado sin perder sus datos', async () => {
    await register('tienda', '201');
    await setPropertyDisconnected('tienda', true);
    expect(await listProperties()).toEqual([]);
    expect(await listProperties({ includeDisconnected: true })).toHaveLength(1);
    expect(await getProperty('tienda')).toMatchObject({ disconnected: true, containerId: '201' });
  });

  it('rechaza estilos vacíos o desconocidos sin cambiar los que tenía', async () => {
    await register('tienda', '201');
    await expect(updateProperty('tienda', { taggingStyles: [] })).rejects.toMatchObject(REJECTED);
    await expect(updateProperty('tienda', { taggingStyles: ['otro'] })).rejects.toMatchObject(REJECTED);
    expect((await getProperty('tienda')).taggingStyles).toEqual(['sdk']);
  });

  it('una propiedad desconocida se informa con el paso a seguir', async () => {
    await expect(getProperty('nadie')).rejects.toThrow(/gtm-tracking:client-context/);
  });
});

describe('renameProperty', () => {
  it('no pisa una sección que la persona escribió con el nombre nuevo', async () => {
    await register('tienda', '1');
    const file = clientPath('Cliente', 'containers.md');
    writeFileSync(file, `${readFileSync(file, 'utf8')}\n## Contactos\n\nEscribir a la agencia.\n`);
    await expect(renameProperty('tienda', 'Contactos')).rejects.toMatchObject(REJECTED);
    expect(readFileSync(file, 'utf8')).toContain('Escribir a la agencia.');
    expect((await getProperty('tienda')).alias).toBe('tienda');
  });

  it('lleva al nombre nuevo las notas, el estado local y todas las referencias, sin tocar la otra propiedad ni GTM', async () => {
    await fill('tienda');
    const renamed = await renameProperty('tienda', 'tienda-pe');

    expect(renamed).toMatchObject({
      alias: 'tienda-pe',
      ga4PropertyId: '555',
      measurementId: 'G-TEST',
      activeWorkspaceId: '7',
    });
    await expect(getProperty('tienda')).rejects.toMatchObject({ code: 'CONFIG_ERROR' });
    expect(await getContainerRole('tienda-pe')).toMatchObject({ roles: ['builder'], confirmed: true });
    expect(isWriteConfirmed(renamed, EMAIL)).toBe(true);

    const state = readState();
    for (const rows of [state.pendingItems, state.managedEntities, state.consents, state.rejections]) {
      expect(rows.map((row) => row.propertyAlias).sort()).toEqual(['otra', 'tienda-pe']);
    }
    expect(state.contracts[0]).toMatchObject({ emitterProperty: 'tienda-pe', receiverProperty: 'otra' });
    expect(state.tagPlacement.pairs).toEqual([{ customHtmlProperty: 'tienda-pe', listenerProperty: 'otra' }]);
    expect(Object.keys(state.properties)).not.toContain('tienda');
    expect(fakeGtm.calls).toEqual([]);
  });

  it('el distribuidor que recibía de ella sigue confirmado', async () => {
    await fill('tienda');
    await renameProperty('tienda', 'tienda-pe');
    expect(await getContainerRole('otra')).toMatchObject({
      roles: ['tracking'],
      confirmed: true,
      receivesFrom: ['tienda-pe'],
    });
  });

  it('una propiedad que recibe de sí misma conserva sus roles', async () => {
    await register('tienda', '201');
    await setContainerRole('tienda', { roles: ['builder', 'tracking'], receivesFrom: ['tienda'] }, EMAIL);
    await renameProperty('tienda', 'tienda-pe');
    expect(await getContainerRole('tienda-pe')).toMatchObject({
      roles: ['builder', 'tracking'],
      confirmed: true,
      receivesFrom: ['tienda-pe'],
    });
  });

  it('rechaza un nombre usado o vacío sin cambiar nada', async () => {
    await register('tienda', '201');
    await register('otra', '202');
    await expect(renameProperty('tienda', 'otra')).rejects.toMatchObject(REJECTED);
    await expect(renameProperty('tienda', '  ')).rejects.toMatchObject(REJECTED);
    expect((await listProperties()).map((item) => item.alias).sort()).toEqual(['otra', 'tienda']);
  });

  it.each(['conventions', 'limitations', 'decisions', 'scripts', 'map', 'monitoring', 'parameters'])(
    'con una copia en conflicto de %s.md no escribe nada',
    async (name) => {
      const { client } = await register('tienda', '201');
      writeFileSync(clientPath(client, `${name} (1).md`), 'copia');
      await expect(renameProperty('tienda', 'tienda-pe')).rejects.toThrow(/copia en conflicto/);
      expect((await listProperties()).map((item) => item.alias)).toEqual(['tienda']);
    }
  );

  it('no pierde lo que la persona escribió en su ficha ni deja atrás lo que vigila y describe', async () => {
    const { client } = await register('tienda', '201');
    const containers = clientPath(client, 'containers.md');
    writeFileSync(
      containers,
      readFileSync(containers, 'utf8').replace(/(\| Sitio \|[^\n]*)/, '| Contacto | Ana |\n$1') +
        '\nOjo: avisar a Ana.\n'
    );
    changeWatchlist({ alias: 'tienda', client }, [{ eventName: 'compra', reason: 'ventas' }], []);
    saveDescription(client, 'tienda', 'compra', 'valor', 'total');
    writeFileSync(clientPath(client, 'catalog.md'), '## tienda\n\n| Evento |\n|---|\n| compra |\n');

    await renameProperty('tienda', 'tienda $& pe');
    expect(readFileSync(containers, 'utf8')).toContain('| Contacto | Ana |');
    expect(readFileSync(containers, 'utf8').split('Ojo: avisar a Ana.')).toHaveLength(2);
    expect(readWatchlist({ alias: 'tienda $& pe', client })).toEqual([{ eventName: 'compra', reason: 'ventas' }]);
    expect([...readDescriptions(client, 'tienda $& pe').values()]).toEqual(['total']);
    expect(readFileSync(clientPath(client, 'catalog.md'), 'utf8')).toContain('## tienda $& pe\n');
  });

  it('con el mismo nombre no hace nada, y funciona en una propiedad quitada', async () => {
    const saved = await register('tienda', '201');
    expect(await renameProperty('tienda', 'tienda')).toEqual(saved);
    await setPropertyDisconnected('tienda', true);
    expect(await renameProperty('tienda', 'tienda-pe')).toMatchObject({ alias: 'tienda-pe', disconnected: true });
  });
});

describe('forgetProperty', () => {
  it('otra propiedad con el mismo nombre no recibe lo que vigilaba ni describía la olvidada', async () => {
    const { client } = await register('tienda', '201');
    changeWatchlist({ alias: 'tienda', client }, [{ eventName: 'compra', reason: 'ventas' }], []);
    saveDescription(client, 'tienda', 'compra', 'valor', 'total');
    await forgetProperty('tienda');
    await register('tienda', '299');
    expect(readWatchlist({ alias: 'tienda', client })).toEqual([]);
    expect(readDescriptions(client, 'tienda').size).toBe(0);
    expect(readFileSync(clientPath(client, 'monitoring.md'), 'utf8')).toContain('ventas');
  });

  it('borra sus notas y todo su estado local, deja intacta la otra propiedad y no toca GTM', async () => {
    await fill('tienda');
    await forgetProperty('tienda');

    await expect(getProperty('tienda')).rejects.toMatchObject({ code: 'CONFIG_ERROR' });
    const state = readState();
    for (const rows of [state.pendingItems, state.consents, state.rejections]) {
      expect(rows.map((row) => row.propertyAlias)).toEqual(['otra']);
    }
    // Lo que creó el plugin se recuerda por contenedor, sin el nombre de la propiedad.
    expect(state.managedEntities.map((row) => row.propertyAlias)).toEqual(['container:201', 'otra']);
    expect(state.contracts).toEqual([]);
    expect(state.tagPlacement).toEqual({ mode: 'independent', pairs: [] });
    expect(Object.keys(state.properties)).not.toContain('tienda');
    expect(await getProperty('otra')).toMatchObject({ containerId: '202' });
    expect(fakeGtm.calls).toEqual([]);
  });

  it('el distribuidor que recibía de ella conserva su rol confirmado', async () => {
    await fill('tienda');
    await forgetProperty('tienda');
    expect(await getContainerRole('otra')).toMatchObject({ roles: ['tracking'], confirmed: true, receivesFrom: [] });
  });

  it('con varios pares quita solo el que la usaba', async () => {
    for (const [index, alias] of ['a', 'b', 'c', 'd'].entries()) await register(alias, String(301 + index));
    await setTagPlacementPolicy(
      {
        mode: 'split_by_type',
        pairs: [
          { customHtmlProperty: 'a', listenerProperty: 'b' },
          { customHtmlProperty: 'c', listenerProperty: 'd' },
        ],
      },
      EMAIL
    );
    await forgetProperty('b');
    expect(readState().tagPlacement).toEqual({
      mode: 'split_by_type',
      pairs: [{ customHtmlProperty: 'c', listenerProperty: 'd' }],
    });
  });

  it('quien reutiliza el nombre no hereda conexiones ni la confirmación de escritura', async () => {
    await fill('tienda');
    await forgetProperty('tienda');
    const again = await register('tienda', '201');
    expect(await getActivePlatformConsent('tienda', 'meta')).toBeNull();
    expect(isWriteConfirmed(again, EMAIL)).toBe(false);
    expect((await getContainerRole('tienda')).confirmed).toBe(false);
  });

  it('al registrar otra vez el contenedor con otro nombre, un tag del plugin sin QA sigue en espera', async () => {
    const container = await registerTestProperty('tienda');
    const ws = container.workspace().workspaceId;
    const tag = container.addTag({ name: 'Sin probar', type: 'html' });
    await recordAgentEntity('tienda', 'tag', tag.tagId!);
    const held = { toPublish: [], toPause: [{ tagId: tag.tagId, reason: 'never-tested' }] };
    expect(await computePublishSplit('tienda', ws)).toMatchObject(held);

    await forgetProperty('tienda');
    await register('ajena', '999');
    expect(await listAgentManagedEntities('ajena')).toEqual([]);
    await registerProperty({
      alias: 'nueva',
      client: 'Otro cliente',
      accountId: container.accountId,
      containerId: container.containerId,
    });
    expect(await computePublishSplit('nueva', ws)).toMatchObject(held);
    expect(readState().managedEntities.map((row) => row.propertyAlias)).toEqual(['nueva']);
  });

  it('ningún nombre puede hacerse pasar por un contenedor olvidado', async () => {
    await expect(register('container:201', '201')).rejects.toMatchObject(REJECTED);
  });

  it('olvidarla dos veces informa que ya no está', async () => {
    await register('tienda', '201');
    await forgetProperty('tienda');
    await expect(forgetProperty('tienda')).rejects.toMatchObject({ code: 'CONFIG_ERROR' });
    expect(existsSync(clientPath('Cliente', 'containers.md'))).toBe(true);
  });
});

describe('confirmación de escritura y contenedor real', () => {
  it('vale solo para la misma cuenta de Google y el mismo contenedor', async () => {
    const property = await register('tienda', '201');
    confirmWrites(property, EMAIL);
    expect(isWriteConfirmed(property, EMAIL.toUpperCase())).toBe(true);
    expect(isWriteConfirmed(property, 'otra@ejemplo.com')).toBe(false);
    expect(isWriteConfirmed({ ...property, containerId: '202' }, EMAIL)).toBe(false);
  });

  it('el ID público se lee de GTM y falla si la cuenta no ve el contenedor', async () => {
    await register('tienda', '201');
    await expect(resolveContainerPublicId('tienda')).rejects.toMatchObject({ code: 'GTM_NOT_FOUND' });
    fakeGtm.addContainer({ containerId: '201', publicId: 'GTM-REAL' });
    expect(await resolveContainerPublicId('tienda')).toBe('GTM-REAL');
  });
});
