/** WebRTC sale por UDP y no pasa por el proxy: sin frenarlo, una página llega a la red interna. */
import { createSocket } from 'node:dgram';
import { expect, it, vi } from 'vitest';
import { defaultLauncher } from '../src/browser/sessions.js';
import { REAL_BROWSER_TIMEOUT_MS } from './helpers/browser.js';

vi.setConfig({ testTimeout: REAL_BROWSER_TIMEOUT_MS });

it('una página no envía nada por WebRTC al equipo', async () => {
  const socket = createSocket('udp4');
  let packets = 0;
  socket.on('message', () => (packets += 1));
  await new Promise<void>((resolve) => socket.bind(0, '127.0.0.1', resolve));
  const browser = await defaultLauncher();
  try {
    const page = await browser.newPage();
    await page.evaluate(`(async () => {
      const peer = new RTCPeerConnection({ iceServers: [{ urls: 'stun:127.0.0.1:${socket.address().port}' }] });
      peer.createDataChannel('x');
      await peer.setLocalDescription(await peer.createOffer());
    })()`);
    await page.waitForTimeout(1_500);
    expect(packets).toBe(0);
  } finally {
    await browser.close();
    socket.close();
  }
});
