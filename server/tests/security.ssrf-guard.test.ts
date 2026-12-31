/**
 * lib/ssrf-guard.ts: direcciones que el navegador nunca puede abrir.
 * Los casos de IP literal no tocan la red para nada; solo los de resolución
 * de dominio mockean `node:dns`.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('node:dns', () => ({ promises: { lookup: vi.fn() } }));

import { promises as dns } from 'node:dns';
import { assertPublicHttpUrl } from '../src/lib/ssrf-guard.js';

afterEach(() => {
  vi.clearAllMocks();
});

describe('assertPublicHttpUrl', () => {
  it('acepta una URL http(s) pública común', async () => {
    vi.mocked(dns.lookup).mockResolvedValue([{ address: '93.184.216.34', family: 4 }] as never);
    await expect(assertPublicHttpUrl('https://ejemplo.com/producto')).resolves.toBeUndefined();
  });

  it('rechaza una URL que no se puede parsear', async () => {
    await expect(assertPublicHttpUrl('no-es-una-url')).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    expect(dns.lookup).not.toHaveBeenCalled();
  });

  it.each(['file:///etc/passwd', 'ftp://ejemplo.com', 'javascript:alert(1)'])(
    'rechaza protocolos que no son http/https: %s',
    async (url) => {
      await expect(assertPublicHttpUrl(url)).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
      expect(dns.lookup).not.toHaveBeenCalled();
    }
  );

  it.each([
    ['http://127.0.0.1/', 'loopback'],
    ['http://127.0.0.1:8080/admin', 'loopback con puerto'],
    ['http://10.0.0.5/', 'RFC1918 10/8'],
    ['http://172.16.5.1/', 'RFC1918 172.16/12'],
    ['http://192.168.1.1/', 'RFC1918 192.168/16'],
    ['http://169.254.169.254/latest/meta-data', 'link-local / metadata de nube'],
    ['http://0.0.0.0/', 'unespecificado'],
    ['http://[::1]/', 'loopback IPv6'],
    ['http://[fe80::1]/', 'link-local IPv6'],
    ['http://[fc00::1]/', 'unique local IPv6'],
    ['http://[64:ff9b::a9fe:a9fe]/', 'NAT64 hacia la metadata de nube'],
    ['http://[64:ff9b::10.0.0.5]/', 'NAT64 con la IPv4 en decimal'],
    ['http://[64:ff9b:1::1]/', 'NAT64 de uso local'],
    ['http://[2002:7f00:1::1]/', '6to4 hacia loopback'],
    ['http://[2001:0:4136:e378::1]/', 'Teredo'],
    ['http://[::ffff:0:127.0.0.1]/', 'IPv4 traducida hacia loopback'],
    ['http://[::ffff:0:a00:5]/', 'IPv4 traducida hacia RFC1918'],
    ['http://[100::1]/', 'descarte'],
    ['http://[2001:db8::1]/', 'documentación IPv6'],
    ['http://[3fff::1]/', 'documentación IPv6 nueva'],
    ['http://[5f00::1]/', 'SRv6'],
    ['http://[2001:20::1]/', 'ORCHIDv2'],
    ['http://192.88.99.1/', 'retransmisión 6to4'],
    ['http://168.63.129.16/', 'servicio interno de Azure'],
  ])('rechaza una IP literal privada/reservada: %s (%s)', async (url) => {
    await expect(assertPublicHttpUrl(url)).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    expect(dns.lookup).not.toHaveBeenCalled();
  });

  it('acepta una IP literal pública', async () => {
    await expect(assertPublicHttpUrl('http://8.8.8.8/')).resolves.toBeUndefined();
    await expect(assertPublicHttpUrl('http://[2001:4860:4860::8888]/')).resolves.toBeUndefined();
    expect(dns.lookup).not.toHaveBeenCalled();
  });

  it('rechaza un dominio que resuelve a una IP privada (protección contra un dominio apuntado a la red interna)', async () => {
    vi.mocked(dns.lookup).mockResolvedValue([{ address: '169.254.169.254', family: 4 }] as never);
    await expect(assertPublicHttpUrl('http://interno.ejemplo.com/')).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
    });
  });

  it('rechaza si CUALQUIERA de las IPs resueltas (multi-A/AAAA) es privada — falla cerrado', async () => {
    vi.mocked(dns.lookup).mockResolvedValue([
      { address: '93.184.216.34', family: 4 },
      { address: '10.0.0.1', family: 4 },
    ] as never);
    await expect(assertPublicHttpUrl('http://mixto.ejemplo.com/')).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
    });
  });

  it('rechaza si el dominio no resuelve (DNS falla)', async () => {
    vi.mocked(dns.lookup).mockRejectedValue(new Error('ENOTFOUND'));
    await expect(assertPublicHttpUrl('https://no-existe-de-verdad.invalid/')).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
    });
  });
});
