/**
 * Ver ARCHITECTURE.md — mecanismo de Environments para QA.
 *
 * El QA reusa el environment estándar `latest` (solo-lectura): crear o
 * reautorizar un environment exige permiso Publish, que la credencial del
 * agente no tiene (ver SECURITY.md, hallazgo 2026-09-16).
 *
 * `latest` sirve la última versión CREADA (no la publicada) — verificado contra
 * GTM el 2026-09-18: sirvió la versión 24 (con el tag bajo prueba) y no la 23,
 * que era la `live`. Por eso el ciclo crea una versión desde el workspace del
 * item justo antes de correr el QA.
 */
import { describe, it, expect, vi } from 'vitest';
import { bindQaEnvironment } from '../src/gtm/environments.js';
import { setQaEnvironment } from '../src/gtm/client.js';
import type { GtmClient, GtmPropertyRecord } from '../src/gtm/client.js';

vi.mock('../src/gtm/client.js', async () => {
  const actual = await vi.importActual<typeof import('../src/gtm/client.js')>('../src/gtm/client.js');
  return { ...actual, setQaEnvironment: vi.fn() };
});

const property: GtmPropertyRecord = {
  alias: 'demo',
  accountId: 'acc1',
  containerId: 'cont1',
  credentialsRef: 'ref',
  activeWorkspaceId: 'ws1',
  qaEnvironmentId: null,
  organizationId: null,
  containerPublicId: null,
  baseUrl: null,
  description: null,
  trackingSdkTagId: null,
  sdkOrigin: null,
  taggingStyles: ['sdk'],
};

function fakeClient(overrides: Partial<GtmClient> = {}): GtmClient {
  return {
    listEnvironments: vi.fn().mockResolvedValue([
      { environmentId: '1', type: 'live', authorizationCode: 'auth-live' },
      { environmentId: '2', type: 'latest', authorizationCode: 'auth-latest' },
    ]),
    ...overrides,
  } as unknown as GtmClient;
}

describe('bindQaEnvironment (QA)', () => {
  it('reusa el environment `latest` del contenedor y devuelve su authorizationCode', async () => {
    const client = fakeClient();

    const result = await bindQaEnvironment(client, property, 'version-1');

    expect(client.listEnvironments).toHaveBeenCalledWith(property);
    expect(result).toEqual({ environmentId: '2', authorizationCode: 'auth-latest' });
  });

  it('no elige un environment de tipo workspace por nombre: la fuente es `latest`', async () => {
    // El nombre de un environment de workspace puede no coincidir con el
    // workspace que sirve (se vio uno llamado "Preview Environment 35" con
    // workspaceId "38"): se ignora y se usa `latest`, que es el que sigue la
    // versión que crea el ciclo de QA.
    const client = fakeClient({
      listEnvironments: vi.fn().mockResolvedValue([
        { environmentId: '2', type: 'latest', authorizationCode: 'auth-latest' },
        {
          environmentId: '60',
          type: 'workspace',
          workspaceId: '38',
          name: 'Preview Environment 35 2026-09-18 110239',
          authorizationCode: 'auth-ws',
        },
      ]),
    });

    const result = await bindQaEnvironment(client, property, 'version-1');

    expect(result).toEqual({ environmentId: '2', authorizationCode: 'auth-latest' });
  });

  it('persiste el environment de QA solo cuando cambia respecto de la propiedad', async () => {
    const client = fakeClient();

    await bindQaEnvironment(client, property, 'version-1');
    expect(setQaEnvironment).toHaveBeenCalledWith('demo', '2');

    vi.mocked(setQaEnvironment).mockClear();
    await bindQaEnvironment(client, { ...property, qaEnvironmentId: '2' }, 'version-2');
    expect(setQaEnvironment).not.toHaveBeenCalled();
  });

  it('falla con GTM_API_ERROR si el contenedor no expone un environment `latest` con authorizationCode', async () => {
    const client = fakeClient({
      listEnvironments: vi.fn().mockResolvedValue([
        { environmentId: '1', type: 'live', authorizationCode: 'auth-live' },
      ]),
    });

    await expect(bindQaEnvironment(client, property, 'version-1')).rejects.toThrow(
      /no expone el environment "latest"/
    );
  });
});
