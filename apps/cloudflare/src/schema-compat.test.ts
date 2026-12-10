import { readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { afterEach, describe, expect, it } from 'vitest';
import { createTestSpace, keyFor, OWNER_KEY, type TestSpace } from './testing/space.js';

const load = createRequire(import.meta.url);
const { SPACE_OPERATIONS } = load('../../desktop/src/space-service.cjs') as { SPACE_OPERATIONS: Record<string, (params: Record<string, unknown>) => { method: 'GET' | 'POST' | 'PUT' | 'DELETE'; path: string; body?: unknown }> };

/**
 * La actualización aplica las migraciones y después publica el Worker nuevo, así que hay
 * un lapso (o un fallo al publicar) en que el código vigente corre con el esquema siguiente,
 * y un espacio sin actualizar corre el código nuevo con el esquema anterior hasta que su
 * organizador actualiza. Esta prueba comprueba el segundo caso: el Worker de hoy sobre la
 * base de la versión anterior (todas las migraciones menos la última) atiende lo que la
 * aplicación llama.
 */
const numbers = readdirSync(new URL('../migrations/', import.meta.url)).filter((name) => name.endsWith('.sql')).map((name) => Number(name.slice(0, 4))).sort((a, b) => a - b);
const PREVIOUS_SCHEMA = numbers.at(-2)!;

let space: TestSpace;
afterEach(() => space?.close());

describe('Worker actual sobre el esquema anterior', () => {
  it('hay una migración anterior contra la cual comparar', () => {
    expect(numbers.length).toBeGreaterThan(1);
    expect(PREVIOUS_SCHEMA).toBeLessThan(numbers.at(-1)!);
  });

  it('da de alta, lista y consulta con las operaciones que usa la aplicación', async () => {
    space = createTestSpace({ schemaUpTo: PREVIOUS_SCHEMA });
    const owner = await space.owner();
    const invited = await space.invite(owner, 'integrante@example.com');
    const member = space.device('uid-integrante');
    expect((await space.accept(member, invited.token)).ok).toBe(true);

    const memberId = (await owner.request('GET', '/v1/members')).data.members.find((item: { role: string }) => item.role === 'member').id as string;
    const samples: Record<string, Record<string, unknown>> = {
      'create-invitation': { email: 'otra@example.com' },
      'set-publish': { memberId, canPublish: true },
      'create-password-reset': { memberId },
    };
    // Cada operación de la lista cerrada de la aplicación, salvo las que borran personas o dispositivos.
    const operations = Object.keys(SPACE_OPERATIONS).filter((name) => !['remove-member', 'remove-device', 'revoke-invitation'].includes(name));
    for (const name of operations) {
      const request = SPACE_OPERATIONS[name]!(samples[name] ?? {});
      const result = await owner.request(request.method, request.path, request.body ?? null);
      expect(result.status, `${name} → ${result.status} ${result.error ?? ''}`).toBeLessThan(500);
      expect(result.ok, `${name} → ${result.error ?? ''}`).toBe(true);
    }
  });

  it('inicia sesión, informa la versión y atiende el historial de chat', async () => {
    space = createTestSpace({ schemaUpTo: PREVIOUS_SCHEMA });
    const owner = await space.owner();
    expect((await owner.request('GET', '/v1/version')).data).toMatchObject({ role: 'owner', appliedSchemaVersion: null });
    const other = space.device('uid-otro-equipo');
    expect((await space.login(other, 'organiza@example.com', keyFor('otra-clave'))).status).toBe(401);
    expect((await space.login(other, 'organiza@example.com', OWNER_KEY)).ok).toBe(true);
    expect((await owner.request('GET', '/v1/me/chat-key')).status).toBeLessThan(500);
    expect((await owner.request('GET', '/v1/me/chats?since=0')).status).toBeLessThan(500);
  });
});
