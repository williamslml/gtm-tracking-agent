/**
 * Ver CLAUDE.md (regla no negociable) y SECURITY.md — gtm_publish_version y
 * gtm_rollback_to_version son las herramientas más sensibles del sistema.
 * Se mockean todos los bordes (cliente de GTM, store de aprobación,
 * reconciliación, historial) para probar exclusivamente la orquestación de
 * seguridad: qué se verifica, en qué orden, y con qué credencial.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../src/gtm/client.js', async () => {
  const actual = await vi.importActual<typeof import('../src/gtm/client.js')>('../src/gtm/client.js');
  // getPublishGtmClientForCredential mockeada explícitamente: su
  // implementación real llama a getPublishGtmClient() por referencia
  // interna del mismo módulo, que NO pasa por este mock — mockear solo
  // getPublishGtmClient hace que gtm_publish_version termine autenticando
  // de verdad contra GOOGLE_PUBLISH_SERVICE_ACCOUNT_JSON (confirmado: así
  // fallaba con un error real de firma JWT antes de este fix).
  return {
    ...actual,
    getGtmClient: vi.fn(),
    getPublishGtmClient: vi.fn(),
    getPublishGtmClientForCredential: vi.fn(),
    getProperty: vi.fn(),
  };
});
vi.mock('../src/gtm/credentials.js', async () => {
  const actual = await vi.importActual<typeof import('../src/gtm/credentials.js')>('../src/gtm/credentials.js');
  return { ...actual, resolvePublishCredential: vi.fn(async () => ({ source: 'service_account' as const })) };
});
vi.mock('../src/approval/store.js', () => ({
  verifyAndConsumeApprovalRecord: vi.fn(),
  releaseApprovalRecord: vi.fn(),
}));
vi.mock('../src/catalog/reconcile.js', () => ({ reconcileAfterPublish: vi.fn(), reconcileAfterRollback: vi.fn() }));
vi.mock('../src/gtm/publish-history.js', () => ({
  recordPublishHistory: vi.fn(),
  listPublishedVersionIds: vi.fn(async () => new Set<string>()),
  assertRollbackTargetInHistory: vi.fn(),
}));
vi.mock('../src/notifications/service.js', () => ({ sendPublishedEmail: vi.fn(), sendRollbackEmail: vi.fn() }));

import { getProperty, getPublishGtmClientForCredential } from '../src/gtm/client.js';
import { releaseApprovalRecord, verifyAndConsumeApprovalRecord } from '../src/approval/store.js';
import { reconcileAfterPublish, reconcileAfterRollback } from '../src/catalog/reconcile.js';
import { assertRollbackTargetInHistory, recordPublishHistory } from '../src/gtm/publish-history.js';
import { AppError, wrapGtmError } from '../src/lib/errors.js';
import { sendPublishedEmail, sendRollbackEmail } from '../src/notifications/service.js';
import { gtm_publish_version, gtm_rollback_to_version } from '../src/mcp/tools/gtm.tools.js';

const property = {
  alias: 'demo',
  accountId: 'acc1',
  containerId: 'cont1',
  credentialsRef: 'ref',
  activeWorkspaceId: 'ws1',
  qaEnvironmentId: null,
};

function fakePublishClient(overrides: Record<string, unknown> = {}) {
  return {
    publishVersion: vi.fn().mockResolvedValue({ compilerError: false }),
    getLiveVersion: vi.fn().mockResolvedValue({ containerVersionId: 'v-old' }),
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getProperty).mockResolvedValue(property as never);
});

describe('gtm_publish_version', () => {
  it('verifica el approvalRecordId ANTES de tocar GTM, con action="publish"', async () => {
    const publishClient = fakePublishClient();
    vi.mocked(getPublishGtmClientForCredential).mockReturnValue(publishClient as never);
    vi.mocked(verifyAndConsumeApprovalRecord).mockResolvedValue({
      id: 'appr-1',
      propertyAlias: 'demo',
      action: 'publish',
      containerVersionId: 'v1',
      approvedBy: 'maria@ejemplo.com',
      approvedAt: new Date(),
      usedAt: new Date(),
    });

    const result = await gtm_publish_version('demo', 'v1', 'appr-1');

    expect(verifyAndConsumeApprovalRecord).toHaveBeenCalledWith({
      id: 'appr-1',
      propertyAlias: 'demo',
      action: 'publish',
      containerVersionId: 'v1',
    });
    expect(publishClient.publishVersion).toHaveBeenCalledWith(property, 'v1');
    expect(recordPublishHistory).toHaveBeenCalledWith(
      expect.objectContaining({
        propertyAlias: 'demo',
        containerVersionId: 'v1',
        approvedBy: 'maria@ejemplo.com',
        isRollback: false,
      })
    );
    expect(reconcileAfterPublish).toHaveBeenCalledWith(publishClient, property, 'v1', 'maria@ejemplo.com');
    expect(sendPublishedEmail).toHaveBeenCalledWith('maria@ejemplo.com', 'v1');
    expect(result).toEqual({ published: true });
  });

  it('nunca llama a GTM si la verificación del approvalRecordId falla', async () => {
    const publishClient = fakePublishClient();
    vi.mocked(getPublishGtmClientForCredential).mockReturnValue(publishClient as never);
    vi.mocked(verifyAndConsumeApprovalRecord).mockRejectedValue(new Error('approvalRecordId desconocido'));

    await expect(gtm_publish_version('demo', 'v1', 'appr-invalido')).rejects.toThrow('approvalRecordId desconocido');

    expect(publishClient.publishVersion).not.toHaveBeenCalled();
    expect(recordPublishHistory).not.toHaveBeenCalled();
    expect(reconcileAfterPublish).not.toHaveBeenCalled();
    expect(sendPublishedEmail).not.toHaveBeenCalled();
  });

  it('lanza AppError si GTM reporta compilerError, sin reconciliar el catálogo', async () => {
    const publishClient = fakePublishClient({ publishVersion: vi.fn().mockResolvedValue({ compilerError: true }) });
    vi.mocked(getPublishGtmClientForCredential).mockReturnValue(publishClient as never);
    vi.mocked(verifyAndConsumeApprovalRecord).mockResolvedValue({
      id: 'appr-1',
      propertyAlias: 'demo',
      action: 'publish',
      containerVersionId: 'v1',
      approvedBy: 'maria@ejemplo.com',
      approvedAt: new Date(),
      usedAt: new Date(),
    });

    await expect(gtm_publish_version('demo', 'v1', 'appr-1')).rejects.toMatchObject({ code: 'GTM_API_ERROR' });
    expect(reconcileAfterPublish).not.toHaveBeenCalled();
  });

  /**
   * Gap real encontrado en auditoría: el approvalRecordId se consume ANTES
   * de llamar a GTM — si esa llamada falla (red, GTM caído), la aprobación
   * ya se perdió sin que nada se haya publicado. No es un hueco de
   * seguridad (sigue sin ejecutar ninguna publicación real), pero el
   * mensaje de error tiene que dejar claro que hace falta una NUEVA
   * aprobación, no uno genérico de red.
   */
  it('si publishVersion falla después de consumir el approvalRecordId, el error indica que hace falta una nueva aprobación', async () => {
    const publishClient = fakePublishClient({ publishVersion: vi.fn().mockRejectedValue(new Error('ECONNRESET')) });
    vi.mocked(getPublishGtmClientForCredential).mockReturnValue(publishClient as never);
    vi.mocked(verifyAndConsumeApprovalRecord).mockResolvedValue({
      id: 'appr-1',
      propertyAlias: 'demo',
      action: 'publish',
      containerVersionId: 'v1',
      approvedBy: 'maria@ejemplo.com',
      approvedAt: new Date(),
      usedAt: new Date(),
    });

    await expect(gtm_publish_version('demo', 'v1', 'appr-1')).rejects.toMatchObject({
      code: 'GTM_API_ERROR',
      message: expect.stringContaining('apruebe de nuevo') as unknown as string,
    });
    // El approvalRecordId ya se consumió (verifyAndConsumeApprovalRecord se
    // llamó) — el bug real es que no hay forma de "devolverlo"; lo único que
    // se puede garantizar es que nada se publicó de verdad.
    expect(verifyAndConsumeApprovalRecord).toHaveBeenCalled();
    expect(recordPublishHistory).not.toHaveBeenCalled();
    expect(reconcileAfterPublish).not.toHaveBeenCalled();
    expect(sendPublishedEmail).not.toHaveBeenCalled();
  });
});

describe('publicación fallida: la aprobación solo se libera si GTM claramente no publicó', () => {
  const approval = (action: 'publish' | 'rollback') => ({
    id: 'appr-1',
    propertyAlias: 'demo',
    action,
    containerVersionId: 'v1',
    approvedBy: 'maria@ejemplo.com',
    approvedAt: new Date(),
    usedAt: new Date(),
  });
  const gtmError = (status: number) => wrapGtmError({ code: status, message: 'x' }, 'publishVersion(demo)');

  async function publishFailingWith(publishVersion: ReturnType<typeof vi.fn>, action: 'publish' | 'rollback' = 'publish') {
    vi.mocked(getPublishGtmClientForCredential).mockReturnValue(fakePublishClient({ publishVersion }) as never);
    vi.mocked(verifyAndConsumeApprovalRecord).mockResolvedValue(approval(action));
    const run = action === 'publish' ? gtm_publish_version : gtm_rollback_to_version;
    const error = await run('demo', 'v1', 'appr-1').then(
      () => null,
      (reason: unknown) => reason as AppError
    );
    expect(error).toBeInstanceOf(AppError);
    expect(recordPublishHistory).not.toHaveBeenCalled();
    return error!;
  }

  it.each([400, 401, 403, 404, 409, 429])('rechazo HTTP %i de GTM: libera la aprobación', async (status) => {
    await publishFailingWith(vi.fn().mockRejectedValue(gtmError(status)));
    expect(releaseApprovalRecord).toHaveBeenCalledWith('appr-1');
  });

  it('error de compilación: libera la aprobación', async () => {
    await publishFailingWith(vi.fn().mockResolvedValue({ compilerError: true }));
    expect(releaseApprovalRecord).toHaveBeenCalledWith('appr-1');
  });

  it('falla antes de llamar a GTM (credencial mal configurada): libera la aprobación', async () => {
    vi.mocked(getPublishGtmClientForCredential).mockImplementation(() => {
      throw new AppError('CONFIG_ERROR', 'sin credencial de publicación');
    });
    vi.mocked(verifyAndConsumeApprovalRecord).mockResolvedValue(approval('publish'));

    await expect(gtm_publish_version('demo', 'v1', 'appr-1')).rejects.toMatchObject({ code: 'CONFIG_ERROR' });
    expect(releaseApprovalRecord).toHaveBeenCalledWith('appr-1');
  });

  it.each([408, 500, 503])('HTTP %i es ambiguo: la aprobación queda consumida y se dice', async (status) => {
    const error = await publishFailingWith(vi.fn().mockRejectedValue(gtmError(status)));
    expect(releaseApprovalRecord).not.toHaveBeenCalled();
    expect(error.message).toContain('no se sabe si GTM la aplicó');
  });

  it('red cortada: la aprobación queda consumida', async () => {
    await publishFailingWith(vi.fn().mockRejectedValue(new Error('ECONNRESET')));
    expect(releaseApprovalRecord).not.toHaveBeenCalled();
  });

  it('rollback rechazado por GTM: libera la aprobación', async () => {
    await publishFailingWith(vi.fn().mockRejectedValue(gtmError(403)), 'rollback');
    expect(releaseApprovalRecord).toHaveBeenCalledWith('appr-1');
  });
});

describe('gtm_rollback_to_version', () => {
  it('una versión fuera del historial no consume la aprobación ni toca GTM', async () => {
    const publishClient = fakePublishClient();
    vi.mocked(getPublishGtmClientForCredential).mockReturnValue(publishClient as never);
    vi.mocked(assertRollbackTargetInHistory).mockRejectedValueOnce(new AppError('VALIDATION_ERROR', 'no está en el historial'));

    await expect(gtm_rollback_to_version('demo', 'v-ajena', 'appr-1')).rejects.toThrow('no está en el historial');

    expect(verifyAndConsumeApprovalRecord).not.toHaveBeenCalled();
    expect(publishClient.publishVersion).not.toHaveBeenCalled();
  });

  it('verifica el approvalRecordId con action="rollback" y registra la versión anterior', async () => {
    const publishClient = fakePublishClient();
    vi.mocked(getPublishGtmClientForCredential).mockReturnValue(publishClient as never);
    vi.mocked(verifyAndConsumeApprovalRecord).mockResolvedValue({
      id: 'appr-2',
      propertyAlias: 'demo',
      action: 'rollback',
      containerVersionId: 'v-target',
      approvedBy: 'carlos@ejemplo.com',
      approvedAt: new Date(),
      usedAt: new Date(),
    });

    const result = await gtm_rollback_to_version('demo', 'v-target', 'appr-2');

    expect(verifyAndConsumeApprovalRecord).toHaveBeenCalledWith({
      id: 'appr-2',
      propertyAlias: 'demo',
      action: 'rollback',
      containerVersionId: 'v-target',
    });
    expect(publishClient.publishVersion).toHaveBeenCalledWith(property, 'v-target');
    expect(recordPublishHistory).toHaveBeenCalledWith(
      expect.objectContaining({ isRollback: true, rolledBackFromVersionId: 'v-old', containerVersionId: 'v-target' })
    );
    expect(reconcileAfterRollback).toHaveBeenCalledWith(publishClient, property, 'v-target', 'carlos@ejemplo.com');
    expect(sendRollbackEmail).toHaveBeenCalledWith(
      'demo',
      expect.objectContaining({ fromVersionId: 'v-old', toVersionId: 'v-target', rolledBackBy: 'carlos@ejemplo.com' })
    );
    expect(result).toEqual({ published: true });
  });

  it('nunca llama a GTM si la verificación falla (aprobado para publish, se pide rollback)', async () => {
    const publishClient = fakePublishClient();
    vi.mocked(getPublishGtmClientForCredential).mockReturnValue(publishClient as never);
    vi.mocked(verifyAndConsumeApprovalRecord).mockRejectedValue(new Error('no para "rollback"'));

    await expect(gtm_rollback_to_version('demo', 'v-target', 'appr-1')).rejects.toThrow('no para "rollback"');
    expect(publishClient.publishVersion).not.toHaveBeenCalled();
    expect(sendRollbackEmail).not.toHaveBeenCalled();
  });

  it('si publishVersion falla después de consumir el approvalRecordId, el error indica que hace falta una nueva aprobación', async () => {
    const publishClient = fakePublishClient({ publishVersion: vi.fn().mockRejectedValue(new Error('ECONNRESET')) });
    vi.mocked(getPublishGtmClientForCredential).mockReturnValue(publishClient as never);
    vi.mocked(verifyAndConsumeApprovalRecord).mockResolvedValue({
      id: 'appr-2',
      propertyAlias: 'demo',
      action: 'rollback',
      containerVersionId: 'v-target',
      approvedBy: 'carlos@ejemplo.com',
      approvedAt: new Date(),
      usedAt: new Date(),
    });

    await expect(gtm_rollback_to_version('demo', 'v-target', 'appr-2')).rejects.toMatchObject({
      code: 'GTM_API_ERROR',
      message: expect.stringContaining('apruebe de nuevo') as unknown as string,
    });
    expect(recordPublishHistory).not.toHaveBeenCalled();
    expect(reconcileAfterRollback).not.toHaveBeenCalled();
    expect(sendRollbackEmail).not.toHaveBeenCalled();
  });
});
