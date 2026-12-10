/**
 * ensureTrackingSdkInstalled — instalación idempotente del tag único que
 * carga el SDK de tracking compartido (sdk/README.md), disparado por el
 * trigger "Initialization - All Pages" (`type: 'INIT'`, mayúsculas — mismo
 * valor real que devuelve/espera la API de GTM, ver comentario del archivo
 * fuente). Se crea si el container no lo tiene todavía — ningún container
 * lo trae creado de entrada.
 *
 * Desde 2026-09-17 el html del tag es el buzón de arranque + la carga del SDK
 * (`buildTrackingSdkTagHtml`), no sólo el `<script src>`, y si el tag ya está
 * en el workspace con un html viejo se refresca SIN publicar (lo publica el
 * flujo normal de aprobación).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

let mockTrackingSdkUrl: string | undefined = 'https://sdk.example.com/v1/tracking-sdk.js';

vi.mock('../src/config/app.js', () => ({
  get TRACKING_SDK_URL() {
    return mockTrackingSdkUrl;
  },
  APP_NAME: 'GTM Tracking Agent',
}));

vi.mock('../src/gtm/client.js', async () => {
  const actual = await vi.importActual<typeof import('../src/gtm/client.js')>('../src/gtm/client.js');
  return { ...actual, getGtmClientForCredential: vi.fn(), getProperty: vi.fn() };
});
// Estas pruebas cubren la instalación en sí: el contenedor es un constructor
// confirmado que admite `sdk` (la decisión se prueba en gtm.tracking-sdk-hub.test.ts
// y gtm.native-tagging-tools.test.ts).
vi.mock('../src/gtm/container-roles.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/gtm/container-roles.js')>()),
  getSdkRoleGate: vi.fn(async () => 'install'),
}));
vi.mock('../src/security/validator.js', async () => {
  const actual = await vi.importActual<typeof import('../src/security/validator.js')>('../src/security/validator.js');
  return { ...actual, validateCustomHTML: vi.fn(actual.validateCustomHTML) };
});

import { getGtmClientForCredential, getProperty } from '../src/gtm/client.js';
import { validateCustomHTML } from '../src/security/validator.js';
import { TRACKING_SDK_INSTALL_MARKER } from '../src/gtm/mappers.js';
import {
  buildTrackingSdkHeadSnippet,
  buildTrackingSdkTagHtml,
  ensureTrackingSdkInstalled,
  isWorkspaceCleanExceptSdkInstall,
  TRACKING_SDK_TAG_NAME,
  TRACKING_SDK_TRIGGER_NAME,
} from '../src/gtm/tracking-sdk-install.js';
import type { WorkspaceDiff } from '../src/approval/diff.js';

const property = {
  alias: 'demo',
  accountId: 'acc1',
  containerId: 'cont1',
  credentialsRef: 'ref',
  activeWorkspaceId: 'ws1',
  qaEnvironmentId: null,
  organizationId: null,
};

const INIT_TRIGGER = { triggerId: 'trg-init', name: 'Initialization - All Pages', type: 'INIT' };
/** El html "viejo" que instalaba la versión anterior del flujo (sin buzón). */
const LEGACY_SDK_HTML = '<script src="https://sdk.example.com/v1/tracking-sdk.js"></script>';

function htmlParameterOf(value: string) {
  return [{ type: 'template', key: 'html', value }];
}

function fakeClient(overrides: Record<string, unknown> = {}) {
  return {
    listTags: vi.fn().mockResolvedValue([]),
    listTriggers: vi.fn().mockResolvedValue([INIT_TRIGGER]),
    createTag: vi.fn().mockResolvedValue({ tagId: 'tag-sdk', name: TRACKING_SDK_TAG_NAME }),
    updateTag: vi.fn().mockResolvedValue({ tagId: 'tag-sdk', name: TRACKING_SDK_TAG_NAME }),
    createTrigger: vi.fn().mockResolvedValue({ triggerId: 'trg-init-new', name: TRACKING_SDK_TRIGGER_NAME, type: 'INIT' }),
    listFolders: vi.fn().mockResolvedValue([{ folderId: 'folder-1', name: 'GTM Tracking Agent' }]),
    createFolder: vi.fn().mockResolvedValue({ folderId: 'folder-1', name: 'GTM Tracking Agent' }),
    moveEntityToFolder: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockTrackingSdkUrl = 'https://sdk.example.com/v1/tracking-sdk.js';
  vi.mocked(getProperty).mockResolvedValue(property as never);
});

describe('buildTrackingSdkTagHtml', () => {
  it('lleva la marca del tag de instalación en la primera línea (comentario HTML) y el script en la segunda', () => {
    const html = buildTrackingSdkTagHtml('https://sdk.example.com/v1/tracking-sdk.js');
    const [firstLine, secondLine] = html.split('\n');
    expect(firstLine.startsWith('<!--')).toBe(true);
    expect(firstLine).toContain(TRACKING_SDK_INSTALL_MARKER);
    expect(secondLine.startsWith('<script>')).toBe(true);
    expect(secondLine.endsWith('</script>')).toBe(true);
  });

  it('define el buzón de arranque (los tres métodos que encolan) y avisa a los 5 s si el SDK no llegó', () => {
    const html = buildTrackingSdkTagHtml('https://sdk.example.com/v1/tracking-sdk.js');
    expect(html).toContain('window.trackerQueue=window.trackerQueue||[]');
    expect(html).toContain('["register"');
    expect(html).toContain('["track"');
    expect(html).toContain('["ecommerce"');
    expect(html).toContain('},5e3)');
    expect(html).toContain('e.src="https://sdk.example.com/v1/tracking-sdk.js"');
    expect(html).toContain('e.async=!0');
    // Sin 'use strict' (pedido del usuario) y sin guardia de registro diferido.
    expect(html).not.toContain('use strict');
    expect(html).not.toContain('__agentRegisterWhenReady');
  });
});

describe('buildTrackingSdkHeadSnippet', () => {
  it('incluye preconnect + dns-prefetch al host del SDK, el buzón y la carga del archivo', () => {
    const snippet = buildTrackingSdkHeadSnippet('https://sdk.example.com/v1/tracking-sdk.js');

    expect(snippet).toContain('<link rel="preconnect" href="https://sdk.example.com" crossorigin>');
    expect(snippet).toContain('<link rel="dns-prefetch" href="https://sdk.example.com">');
    expect(snippet).toContain('window.trackerQueue=window.trackerQueue||[]');
    expect(snippet).toContain('e.src="https://sdk.example.com/v1/tracking-sdk.js"');
    // No es un tag de GTM: no lleva la marca del tag.
    expect(snippet).not.toContain(TRACKING_SDK_INSTALL_MARKER);
  });
});

describe('ensureTrackingSdkInstalled', () => {
  it('sin TRACKING_SDK_URL configurada, devuelve installed:false sin tocar GTM', async () => {
    mockTrackingSdkUrl = undefined;
    const client = fakeClient();
    vi.mocked(getGtmClientForCredential).mockReturnValue(client as never);

    const result = await ensureTrackingSdkInstalled('demo', 'ws1');

    expect(result).toEqual({ installed: false, reason: 'sdk-not-configured' });
    expect(client.listTags).not.toHaveBeenCalled();
    expect(client.createTag).not.toHaveBeenCalled();
  });

  it('con la URL configurada y el trigger "Initialization - All Pages" (type: INIT) ya creado, crea el tag apuntando a él sin crear un trigger nuevo', async () => {
    const client = fakeClient();
    vi.mocked(getGtmClientForCredential).mockReturnValue(client as never);

    const result = await ensureTrackingSdkInstalled('demo', 'ws1');

    expect(result).toEqual({
      installed: true,
      alreadyExisted: false,
      htmlRefreshed: false,
      tagId: 'tag-sdk',
      triggerId: 'trg-init',
      triggerCreated: false,
    });
    expect(client.createTrigger).not.toHaveBeenCalled();
    expect(client.createTag).toHaveBeenCalledWith(
      property,
      'ws1',
      expect.objectContaining({
        name: TRACKING_SDK_TAG_NAME,
        type: 'html',
        firingTriggerId: ['trg-init'],
        parameter: htmlParameterOf(buildTrackingSdkTagHtml('https://sdk.example.com/v1/tracking-sdk.js')),
      })
    );
    expect(client.moveEntityToFolder).toHaveBeenCalledWith(property, 'ws1', 'folder-1', { tagId: ['tag-sdk'] });
    // El HTML fijo (siempre nuestro, nunca generado por el modelo) igual
    // pasa por el mismo validador que gtm_create_tag — mismo criterio de
    // "primera línea de defensa".
    expect(validateCustomHTML).toHaveBeenCalledWith(buildTrackingSdkTagHtml('https://sdk.example.com/v1/tracking-sdk.js'));
  });

  // Bug real corregido (2026-09-14): ningún container trae el trigger de
  // inicialización creado de entrada — hay que crearlo, nunca fallar.
  it('sin ningún trigger "INIT" en el workspace, lo CREA y lo usa para disparar el tag', async () => {
    const client = fakeClient({ listTriggers: vi.fn().mockResolvedValue([{ triggerId: 'trg-click', type: 'CLICK' }]) });
    vi.mocked(getGtmClientForCredential).mockReturnValue(client as never);

    const result = await ensureTrackingSdkInstalled('demo', 'ws1');

    expect(client.createTrigger).toHaveBeenCalledWith(property, 'ws1', { name: TRACKING_SDK_TRIGGER_NAME, type: 'INIT' });
    expect(client.createTag).toHaveBeenCalledWith(
      property,
      'ws1',
      expect.objectContaining({ firingTriggerId: ['trg-init-new'] })
    );
    expect(client.moveEntityToFolder).toHaveBeenCalledWith(property, 'ws1', 'folder-1', { triggerId: ['trg-init-new'] });
    expect(result).toEqual({
      installed: true,
      alreadyExisted: false,
      htmlRefreshed: false,
      tagId: 'tag-sdk',
      triggerId: 'trg-init-new',
      triggerCreated: true,
    });
  });

  // Bug real corregido (2026-09-14, hallazgo del usuario contra "Sitio
  // de prueba", GTM-PRUEBA01, confirmado consultando la API real): un
  // trigger creado en esta misma corrida con `type: 'INIT'` (mayúsculas)
  // volvió de un `listTriggers` posterior como `type: 'init'` (minúsculas)
  // — la API de GTM no es consistente con el casing entre `create` y
  // `list`. Comparar en mayúsculas estricto (como se hacía antes de este
  // fix) podía no volver a encontrar un trigger recién creado y terminar
  // creando uno de más. Se compara sin distinguir mayúsculas/minúsculas.
  it('type en minúsculas ("init") SÍ matchea — la API de GTM no es consistente con el casing entre crear y listar, se reusa igual', async () => {
    const client = fakeClient({
      listTriggers: vi.fn().mockResolvedValue([{ triggerId: 'trg-lowercase', name: 'Initialization - All Pages', type: 'init' }]),
    });
    vi.mocked(getGtmClientForCredential).mockReturnValue(client as never);

    const result = await ensureTrackingSdkInstalled('demo', 'ws1');

    expect(client.createTrigger).not.toHaveBeenCalled();
    expect(result).toMatchObject({ installed: true, triggerCreated: false, triggerId: 'trg-lowercase' });
  });

  it('si el HTML del tag no pasa el validador, lanza AppError y nunca llama a client.createTag', async () => {
    vi.mocked(validateCustomHTML).mockReturnValueOnce({ valid: false, errors: ['error de prueba'], warnings: [] });
    const client = fakeClient();
    vi.mocked(getGtmClientForCredential).mockReturnValue(client as never);

    await expect(ensureTrackingSdkInstalled('demo', 'ws1')).rejects.toMatchObject({
      name: 'AppError',
      code: 'VALIDATION_ERROR',
    });
    expect(client.createTag).not.toHaveBeenCalled();
  });

  it('llamado 2 veces seguidas no duplica el tag: la segunda vez devuelve alreadyExisted:true con el trigger que ya usaba, sin reescribir nada', async () => {
    const client = fakeClient({
      listTags: vi.fn().mockResolvedValue([
        {
          tagId: 'tag-sdk',
          name: TRACKING_SDK_TAG_NAME,
          firingTriggerId: ['trg-init'],
          parameter: htmlParameterOf(buildTrackingSdkTagHtml('https://sdk.example.com/v1/tracking-sdk.js')),
        },
      ]),
    });
    vi.mocked(getGtmClientForCredential).mockReturnValue(client as never);

    const result = await ensureTrackingSdkInstalled('demo', 'ws1');

    expect(result).toEqual({
      installed: true,
      alreadyExisted: true,
      htmlRefreshed: false,
      tagId: 'tag-sdk',
      triggerId: 'trg-init',
      triggerCreated: false,
    });
    expect(client.createTag).not.toHaveBeenCalled();
    expect(client.createTrigger).not.toHaveBeenCalled();
    expect(client.updateTag).not.toHaveBeenCalled();
  });

  it('si el tag ya está en el workspace con el html viejo (sólo <script src>, sin buzón), refresca el html SIN publicar', async () => {
    const client = fakeClient({
      listTags: vi.fn().mockResolvedValue([
        {
          tagId: 'tag-sdk',
          name: TRACKING_SDK_TAG_NAME,
          firingTriggerId: ['trg-init'],
          parameter: htmlParameterOf(LEGACY_SDK_HTML),
        },
      ]),
    });
    vi.mocked(getGtmClientForCredential).mockReturnValue(client as never);

    const result = await ensureTrackingSdkInstalled('demo', 'ws1');

    expect(result).toEqual({
      installed: true,
      alreadyExisted: true,
      htmlRefreshed: true,
      tagId: 'tag-sdk',
      triggerId: 'trg-init',
      triggerCreated: false,
    });
    // Se actualiza el html preservando el resto del tag (incluido su trigger):
    // nunca se publica desde acá.
    expect(client.updateTag).toHaveBeenCalledWith(
      property,
      'ws1',
      'tag-sdk',
      expect.objectContaining({
        tagId: 'tag-sdk',
        name: TRACKING_SDK_TAG_NAME,
        firingTriggerId: ['trg-init'],
        parameter: htmlParameterOf(buildTrackingSdkTagHtml('https://sdk.example.com/v1/tracking-sdk.js')),
      })
    );
    expect(client.createTag).not.toHaveBeenCalled();
  });

  // Bug real corregido (2026-09-14, hallazgo del usuario contra "Sitio
  // de prueba", GTM-PRUEBA01): una versión anterior de esta función aceptaba
  // un `exclusiveWorkspace: true` que reusaba CUALQUIER tag `type: 'html'`
  // presente en el workspace aislado del SDK, asumiendo que ese workspace
  // "no podía tener nada más" — premisa falsa: un workspace NUEVO de GTM no
  // arranca vacío, es una copia de todo lo que ya está publicado en el
  // contenedor. En "Sitio de prueba" ya había un tag Custom HTML preexistente
  // sin relación ("HTML personalizado", para ocultar un badge del builder
  // del sitio) — el fallback lo confundió con el SDK, nunca creó el tag/
  // trigger real, y quedó guardado ESE tagId ajeno como si fuera el del SDK
  // (`trackingSdkTagId`, ver gtm.sdk-install-route.test.ts). Eliminado por
  // completo: solo se matchea por nombre exacto, sin importar el workspace.
  it('NUNCA reusa un tag `html` sin relación, ni siquiera si es el único presente en el workspace (era exactamente el bug real)', async () => {
    const client = fakeClient({
      listTags: vi.fn().mockResolvedValue([
        {
          tagId: 'tag-preexistente',
          name: 'HTML personalizado',
          type: 'html',
          firingTriggerId: ['trg-otro'],
          parameter: htmlParameterOf('<script>otra cosa</script>'),
        },
      ]),
    });
    vi.mocked(getGtmClientForCredential).mockReturnValue(client as never);

    const result = await ensureTrackingSdkInstalled('demo', 'ws1');

    expect(result.installed && result.alreadyExisted).toBe(false);
    expect(client.createTag).toHaveBeenCalled();
    expect(client.updateTag).not.toHaveBeenCalled();
  });

  it('un tag renombrado a mano (mismo nombre exacto esperado, no coincide) NO se reusa — se crea uno nuevo (la tolerancia a rename vive en trackingSdkTagId, por ID, no acá)', async () => {
    const client = fakeClient({
      listTags: vi.fn().mockResolvedValue([
        { tagId: 'tag-renombrado', name: 'Un nombre distinto que le puso alguien', type: 'html', firingTriggerId: ['trg-init'] },
      ]),
    });
    vi.mocked(getGtmClientForCredential).mockReturnValue(client as never);

    const result = await ensureTrackingSdkInstalled('demo', 'ws1');

    expect(result.installed && result.alreadyExisted).toBe(false);
    expect(client.createTag).toHaveBeenCalled();
  });

  it('si GTM no devuelve triggerId al crear el trigger de inicialización, lanza AppError y no crea el tag', async () => {
    const client = fakeClient({
      listTriggers: vi.fn().mockResolvedValue([]),
      createTrigger: vi.fn().mockResolvedValue({ name: TRACKING_SDK_TRIGGER_NAME, type: 'INIT' }),
    });
    vi.mocked(getGtmClientForCredential).mockReturnValue(client as never);

    await expect(ensureTrackingSdkInstalled('demo', 'ws1')).rejects.toMatchObject({
      name: 'AppError',
      code: 'GTM_API_ERROR',
    });
    expect(client.createTag).not.toHaveBeenCalled();
  });
});

describe('isWorkspaceCleanExceptSdkInstall', () => {
  // Bug real corregido (2026-09-14), hallazgo del usuario contra "Sitio
  // de prueba" (GTM-PRUEBA01), reproducido en vivo consultando la API real:
  // `diff.workspace.*` sale de `workspaces.*.list` (trae `path`/
  // `workspaceId`/`tagManagerUrl`) y `diff.live.*` sale de la versión
  // publicada (`versions.get`, sin esos campos) — para la MISMA entidad, sin
  // que cambiara un solo bit de su contenido real, comparar `raw` tal cual
  // los devuelve la API SIEMPRE los veía como distintos. Con cualquier
  // entidad preexistente en el contenedor (el caso normal, no la excepción)
  // este guard nunca pasaba, y "Verificar" quedaba solo en
  // `installed-not-published` para siempre.
  const preexistingTagLive = {
    entityType: 'tag' as const,
    entityId: '3',
    name: 'HTML personalizado',
    raw: { accountId: 'acc1', containerId: 'cont1', tagId: '3', name: 'HTML personalizado', type: 'html', parameter: [], fingerprint: 'f1' },
  };
  const preexistingTagWorkspace = {
    ...preexistingTagLive,
    raw: {
      ...preexistingTagLive.raw,
      path: 'accounts/acc1/containers/cont1/workspaces/8/tags/3',
      workspaceId: '8',
      tagManagerUrl: 'https://tagmanager.google.com/...',
    },
  };
  const sdkTagWorkspace = {
    entityType: 'tag' as const,
    entityId: '11',
    name: TRACKING_SDK_TAG_NAME,
    raw: { tagId: '11', name: TRACKING_SDK_TAG_NAME, type: 'html', workspaceId: '8', path: '...' },
  };
  const sdkTriggerWorkspace = {
    entityType: 'trigger' as const,
    entityId: '9',
    name: TRACKING_SDK_TRIGGER_NAME,
    raw: { triggerId: '9', name: TRACKING_SDK_TRIGGER_NAME, type: 'init', workspaceId: '8', path: '...' },
  };

  function baseDiff(overrides: Partial<WorkspaceDiff> = {}): WorkspaceDiff {
    return {
      live: { tags: [preexistingTagLive], triggers: [], variables: [] },
      workspace: { tags: [preexistingTagWorkspace, sdkTagWorkspace], triggers: [sdkTriggerWorkspace], variables: [] },
      delta: null,
      customHtmlDiffs: [],
      pauseReasons: {},
      ...overrides,
    };
  }

  it('un tag preexistente SIN cambios reales (solo con metadata extra de `path`/`workspaceId`/`tagManagerUrl` del lado del workspace) no bloquea la auto-publicación', () => {
    expect(isWorkspaceCleanExceptSdkInstall(baseDiff(), '11', '9')).toBe(true);
  });

  it('un tag preexistente que SÍ cambió de verdad (contenido distinto, no solo metadata) sigue bloqueando la auto-publicación', () => {
    const diff = baseDiff({
      workspace: {
        tags: [
          { ...preexistingTagWorkspace, raw: { ...preexistingTagWorkspace.raw, parameter: [{ type: 'template', key: 'html', value: '<script>otro contenido</script>' }] } },
          sdkTagWorkspace,
        ],
        triggers: [sdkTriggerWorkspace],
        variables: [],
      },
    });
    expect(isWorkspaceCleanExceptSdkInstall(diff, '11', '9')).toBe(false);
  });

  it('un tag nuevo, distinto del SDK, agregado por alguien más al workspace sigue bloqueando la auto-publicación', () => {
    const diff = baseDiff({
      workspace: {
        tags: [preexistingTagWorkspace, sdkTagWorkspace, { entityType: 'tag' as const, entityId: '12', name: 'Otro tag nuevo', raw: { tagId: '12', name: 'Otro tag nuevo', type: 'html' } }],
        triggers: [sdkTriggerWorkspace],
        variables: [],
      },
    });
    expect(isWorkspaceCleanExceptSdkInstall(diff, '11', '9')).toBe(false);
  });
});
