import { describe, expect, it } from 'vitest';
import { createSpaceInvitationLink } from './space-invitation-link';

describe('enlaces de invitación', () => {
  const token = 'a'.repeat(64);

  it('incluye la dirección del espacio y el código', () => {
    const link = new URL(createSpaceInvitationLink('https://gtm-agent.team.workers.dev', token));
    expect(`${link.protocol}//${link.hostname}`).toBe('gtm-tracking-agent://invite');
    expect(link.searchParams.get('space')).toBe('https://gtm-agent.team.workers.dev');
    expect(link.searchParams.get('token')).toBe(token);
  });

  it.each([
    ['https://example.com', token],
    ['https://gtm-agent.team.workers.dev/admin', token],
    ['https://gtm-agent.team.workers.dev', 'corto'],
  ])('no arma enlaces con destinos o códigos no válidos', (workerUrl, value) => {
    expect(() => createSpaceInvitationLink(workerUrl, value)).toThrow('El enlace de invitación no es válido.');
  });
});
