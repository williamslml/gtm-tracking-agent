/** En qué propiedad se crea cada tipo de tag, y su relación con los roles. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/stape/gateway.js', async () => (await import('./helpers/fake-gtm.js')).gatewayMock());

import { registerProperty, updateProperty } from '../src/gtm/client.js';
import { getContainerRole } from '../src/gtm/container-roles.js';
import { getTagPlacementPolicy, setTagPlacementPolicy } from '../src/gtm/tag-placement-policy.js';
import { buildTrackingSdkTagHtml } from '../src/gtm/tracking-sdk-install.js';
import { readState } from '../src/store/state.js';
import { fakeGtm, registerTestProperty } from './helpers/fake-gtm.js';

const EMAIL = 'persona@ejemplo.com';
const [PROP_A, PROP_B, PROP_C, PROP_D] = ['prop-a', 'prop-b', 'prop-c', 'prop-d'] as const;

beforeEach(async () => {
  fakeGtm.reset();
  for (const [index, alias] of [PROP_A, PROP_B, PROP_C, PROP_D].entries()) {
    await registerProperty({
      alias,
      client: 'Cliente',
      accountId: '1',
      containerId: String(index + 1),
      baseUrl: `https://sitio${index}.test`,
    });
  }
});

describe('getTagPlacementPolicy', () => {
  it('sin fila configurada, devuelve independent con pairs vacíos por default', async () => {
    await expect(getTagPlacementPolicy()).resolves.toEqual({
      mode: 'independent',
      pairs: [],
    });
  });
});

describe('setTagPlacementPolicy', () => {
  it('rechaza split_by_type sin ningún par', async () => {
    await expect(setTagPlacementPolicy({ mode: 'split_by_type' }, EMAIL)).rejects.toMatchObject({
      name: 'AppError',
      code: 'VALIDATION_ERROR',
    });
  });

  it('rechaza un par con la misma propiedad para los dos tipos', async () => {
    await expect(
      setTagPlacementPolicy(
        {
          mode: 'split_by_type',
          pairs: [{ customHtmlProperty: PROP_A, listenerProperty: PROP_A }],
        },
        EMAIL
      )
    ).rejects.toMatchObject({ name: 'AppError', code: 'VALIDATION_ERROR' });
  });

  it('rechaza un alias repetido entre pares (cada propiedad tiene un solo rol)', async () => {
    await expect(
      setTagPlacementPolicy(
        {
          mode: 'split_by_type',
          pairs: [
            { customHtmlProperty: PROP_A, listenerProperty: PROP_B },
            { customHtmlProperty: PROP_A, listenerProperty: PROP_C },
          ],
        },
        EMAIL
      )
    ).rejects.toMatchObject({ name: 'AppError', code: 'VALIDATION_ERROR' });
  });

  it('guarda split_by_type con un par y lo devuelve en la siguiente lectura', async () => {
    const result = await setTagPlacementPolicy(
      {
        mode: 'split_by_type',
        pairs: [{ customHtmlProperty: PROP_A, listenerProperty: PROP_B }],
      },
      EMAIL
    );

    const saved = { mode: 'split_by_type', pairs: [{ customHtmlProperty: PROP_A, listenerProperty: PROP_B }] };
    expect(result).toEqual({ ...saved, warnings: [] });
    await expect(getTagPlacementPolicy()).resolves.toEqual(saved);
  });

  it('avisa si el que solo envía tiene el SDK publicado', async () => {
    const hub = await registerTestProperty('distribuidor');
    hub.addTag({
      name: 'SDK',
      type: 'html',
      parameter: [
        {
          type: 'template',
          key: 'html',
          value: buildTrackingSdkTagHtml({
            url: 'https://cdn.jsdelivr.net/npm/x@1.0.0/tracking-sdk.min.js',
            integrity: 'sha384-x',
          }),
        },
      ],
    });
    hub.publishWorkspace();
    const { warnings } = await setTagPlacementPolicy(
      { mode: 'split_by_type', pairs: [{ customHtmlProperty: PROP_A, listenerProperty: 'distribuidor' }] },
      EMAIL
    );
    expect(warnings).toEqual([expect.stringMatching(/"distribuidor" sigue cargando el SDK/)]);
    expect(readState().tagPlacement).not.toHaveProperty('warnings');
  });

  it('si el distribuidor es de otro cliente, no guarda la política ni ningún rol', async () => {
    await registerProperty({ alias: 'ajena', client: 'Otro', accountId: '1', containerId: '9' });
    await expect(
      setTagPlacementPolicy(
        { mode: 'split_by_type', pairs: [{ customHtmlProperty: PROP_A, listenerProperty: 'ajena' }] },
        EMAIL
      )
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    expect((await getTagPlacementPolicy()).mode).toBe('independent');
    expect((await getContainerRole(PROP_A)).confirmed).toBe(false);
  });

  it('guarda varios pares y mantiene su orden', async () => {
    const result = await setTagPlacementPolicy(
      {
        mode: 'split_by_type',
        pairs: [
          { customHtmlProperty: PROP_A, listenerProperty: PROP_B },
          { customHtmlProperty: PROP_C, listenerProperty: PROP_D },
        ],
      },
      EMAIL
    );

    expect(result.pairs).toEqual([
      { customHtmlProperty: PROP_A, listenerProperty: PROP_B },
      { customHtmlProperty: PROP_C, listenerProperty: PROP_D },
    ]);
    const rows = readState().tagPlacement.pairs;
    expect(rows).toHaveLength(2);
  });

  it('reescribir pares reemplaza por completo los viejos, no acumula', async () => {
    await setTagPlacementPolicy(
      {
        mode: 'split_by_type',
        pairs: [
          { customHtmlProperty: PROP_A, listenerProperty: PROP_B },
          { customHtmlProperty: PROP_C, listenerProperty: PROP_D },
        ],
      },
      EMAIL
    );

    const result = await setTagPlacementPolicy(
      {
        mode: 'split_by_type',
        pairs: [{ customHtmlProperty: PROP_D, listenerProperty: PROP_C }],
      },
      EMAIL
    );

    expect(result.pairs).toEqual([{ customHtmlProperty: PROP_D, listenerProperty: PROP_C }]);
    const rows = readState().tagPlacement.pairs;
    expect(rows).toHaveLength(1);
  });

  it('volver a independent limpia los pares guardados (no quedan huérfanos de un split anterior)', async () => {
    await setTagPlacementPolicy(
      {
        mode: 'split_by_type',
        pairs: [{ customHtmlProperty: PROP_A, listenerProperty: PROP_B }],
      },
      EMAIL
    );

    const result = await setTagPlacementPolicy({ mode: 'independent' }, EMAIL);

    expect(result).toEqual({ mode: 'independent', pairs: [], warnings: [] });
    const rows = readState().tagPlacement.pairs;
    expect(rows).toHaveLength(0);
  });

  it('upsert: llamar dos veces no duplica la política ni deja pares colgados', async () => {
    await setTagPlacementPolicy(
      {
        mode: 'split_by_type',
        pairs: [{ customHtmlProperty: PROP_A, listenerProperty: PROP_B }],
      },
      EMAIL
    );
    await setTagPlacementPolicy({ mode: 'independent' }, EMAIL);
    await setTagPlacementPolicy(
      {
        mode: 'split_by_type',
        pairs: [{ customHtmlProperty: PROP_B, listenerProperty: PROP_A }],
      },
      EMAIL
    );

    const rows = readState().tagPlacement.pairs;
    expect(rows).toHaveLength(1);
    expect(rows).toEqual([{ customHtmlProperty: PROP_B, listenerProperty: PROP_A }]);
  });

  it('un par confirma los roles y la relación; volver a independent no los borra', async () => {
    await setTagPlacementPolicy(
      { mode: 'split_by_type', pairs: [{ customHtmlProperty: PROP_A, listenerProperty: PROP_B }] },
      EMAIL
    );
    expect(await getContainerRole(PROP_A)).toMatchObject({ roles: ['builder'], confirmed: true, confirmedBy: EMAIL });
    expect(await getContainerRole(PROP_B)).toMatchObject({
      roles: ['tracking'],
      confirmed: true,
      receivesFrom: [PROP_A],
    });

    await setTagPlacementPolicy({ mode: 'independent' }, EMAIL);
    expect((await getContainerRole(PROP_A)).roles).toEqual(['builder']);
  });

  it('no deja dos constructores en la misma ruta, pero respeta lo que ya estaba guardado', async () => {
    const split = (builder: string, listener: string) =>
      setTagPlacementPolicy(
        { mode: 'split_by_type', pairs: [{ customHtmlProperty: builder, listenerProperty: listener }] },
        EMAIL
      );
    await updateProperty(PROP_B, { baseUrl: 'https://sitio0.test' });
    await split(PROP_A, PROP_B);
    await expect(split(PROP_B, PROP_A)).rejects.toThrow(/No se guardó nada/);
    expect((await getContainerRole(PROP_B)).roles).toEqual(['tracking']);
    expect((await getTagPlacementPolicy()).pairs[0]).toMatchObject({ customHtmlProperty: PROP_A });
    await expect(split(PROP_A, PROP_B)).resolves.toMatchObject({ mode: 'split_by_type' });
  });

  it('una propiedad que no está registrada se rechaza sin guardar nada', async () => {
    await expect(
      setTagPlacementPolicy(
        { mode: 'split_by_type', pairs: [{ customHtmlProperty: PROP_A, listenerProperty: 'no-existe' }] },
        EMAIL
      )
    ).rejects.toMatchObject({ code: 'CONFIG_ERROR' });
    expect(await getTagPlacementPolicy()).toEqual({ mode: 'independent', pairs: [] });
  });
});
