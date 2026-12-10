/**
 * Higiene de versiones (`gtm/versions.ts`): el QA crea una versión por corrida y
 * el contenedor de prueba llegó a tener **74** versiones basura. La poda conserva
 * la publicada y las más nuevas, y nunca rompe el versionado.
 */
import { describe, expect, it, vi } from 'vitest';

const estado = vi.hoisted(() => ({
  versiones: [] as Array<{ containerVersionId: string }>,
  live: '7',
  borradas: [] as string[],
  fallaBorrado: null as string | null,
  fallaLive: false,
}));

vi.mock('../src/gtm/client.js', async () => {
  const actual = await vi.importActual<typeof import('../src/gtm/client.js')>('../src/gtm/client.js');
  const fake = () => ({
    listVersions: vi.fn(async () => estado.versiones),
    getLiveVersion: vi.fn(async () => {
      if (estado.fallaLive) throw new Error('GTM no respondió');
      return { containerVersionId: estado.live };
    }),
    deleteVersion: vi.fn(async (_property: unknown, id: string) => {
      if (estado.fallaBorrado && id === estado.fallaBorrado) throw new Error('cuota de la API de GTM excedida');
      estado.borradas.push(id);
    }),
  });
  return {
    ...actual,
    getProperty: vi.fn(async () => ({ alias: 'Test' })),
    getGtmClient: fake,
    getGtmClientForCredential: fake,
  };
});

const { pruneJunkVersions } = await import('../src/gtm/versions.js');
const { recordPublishHistory } = await import('../src/gtm/publish-history.js');
const { gtm_delete_version, gtm_cleanup_discarded_versions } = await import('../src/mcp/tools/gtm.tools.js');

describe('versiones del historial de publicaciones', () => {
  const publicar = (propertyAlias: string, containerVersionId: string) =>
    recordPublishHistory({ propertyAlias, containerVersionId, approvedBy: 'a@ejemplo.com', isRollback: false });

  it('la poda nunca borra una versión que esta propiedad ya publicó', async () => {
    await publicar('ConHistorial', '2');
    await publicar('Otra', '3');
    estado.versiones = ['1', '2', '3', '7'].map((containerVersionId) => ({ containerVersionId }));
    estado.live = '7';
    estado.borradas = [];
    estado.fallaBorrado = null;

    const resultado = await pruneJunkVersions('ConHistorial', { keep: 0 });

    // '3' solo está en el historial de OTRA propiedad: acá es basura.
    expect(resultado.borradas.sort()).toEqual(['1', '3']);
    expect(resultado.conservadas.sort()).toEqual(['2', '7']);
  });

  it('las tools de borrado rechazan versiones publicadas sin borrar ninguna', async () => {
    await publicar('Test', '42');
    estado.borradas = [];

    await expect(gtm_delete_version('Test', '42')).rejects.toThrow(/historial de publicaciones/);
    await expect(gtm_cleanup_discarded_versions('Test', ['41', '42'])).rejects.toThrow(/historial de publicaciones/);
    expect(estado.borradas).toEqual([]);
  });
});

describe('pruneJunkVersions', () => {
  it('conserva la publicada y las más nuevas, y borra el resto', async () => {
    estado.versiones = ['7', '8', '9', '10', '11'].map((containerVersionId) => ({ containerVersionId }));
    estado.live = '7';
    estado.borradas = [];
    estado.fallaBorrado = null;

    const resultado = await pruneJunkVersions('Test', { keep: 2 });

    // Conserva 11 y 10 (las más nuevas) + 7 (la publicada); borra 9 y 8.
    expect(resultado.conservadas.sort()).toEqual(['10', '11', '7']);
    expect(resultado.borradas.sort()).toEqual(['8', '9']);
    expect(resultado.pendientes).toBe(0);
  });

  it('corta y deja pendientes cuando la cuota de GTM se agota', async () => {
    estado.versiones = ['7', '8', '9', '10'].map((containerVersionId) => ({ containerVersionId }));
    estado.live = '7';
    estado.borradas = [];
    estado.fallaBorrado = '9';

    const resultado = await pruneJunkVersions('Test', { keep: 1 });

    // El primer borrado (9) es el que se topa con la cuota: no se borra nada más
    // y queda pendiente para la próxima corrida (la poda es idempotente).
    expect(resultado.borradas).toEqual([]);
    expect(resultado.pendientes).toBeGreaterThan(0);
  });

  it('aborta sin borrar nada si no pudo leer la versión publicada (falla cerrado)', async () => {
    // La live NUNCA se toca: si no se pudo averiguar cuál es, la poda se omite
    // (antes quedaba `liveId = ''` y sólo la negativa de GTM la salvaba —
    // auditoría 2026-09-19).
    estado.versiones = ['7', '8', '9'].map((containerVersionId) => ({ containerVersionId }));
    estado.live = '7';
    estado.borradas = [];
    estado.fallaBorrado = null;
    estado.fallaLive = true;

    const resultado = await pruneJunkVersions('Test', { keep: 0 });
    estado.fallaLive = false;

    expect(resultado.borradas).toEqual([]);
    expect(resultado.pendientes).toBe(3);
  });

  it('es idempotente: sin versiones para borrar, no borra nada', async () => {
    estado.versiones = ['7', '8'].map((containerVersionId) => ({ containerVersionId }));
    estado.live = '7';
    estado.borradas = [];
    estado.fallaBorrado = null;

    const resultado = await pruneJunkVersions('Test', { keep: 5 });
    expect(resultado.borradas).toEqual([]);
  });
});
