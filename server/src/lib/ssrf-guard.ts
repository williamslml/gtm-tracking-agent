/**
 * Protección SSRF para las URLs que decide el modelo de IA y que Playwright
 * visita desde el equipo de la persona. Sin esto, el navegador sirve para llegar a servicios locales,
 * a la red privada, a la metadata de la nube (169.254.169.254) o a `file://`.
 *
 * Se aplica en dos capas (ver `browser/navigation-guard.ts`):
 * 1. `assertPublicHttpUrl` antes de cada `page.goto`: exige http/https y una
 *    dirección pública.
 * 2. Un proxy local de salida que filtra TODO el tráfico del navegador con
 *    `resolvePublicAddresses`: cubre redirecciones, links, scripts, iframes,
 *    subrecursos y WebSockets, y se conecta a la IP ya validada (sin ventana
 *    para DNS rebinding).
 *
 * Bloquea por RANGO DE IP resuelto (no por lista de dominios permitidos)
 * porque el registro de propiedades no guarda dominios declarados por el
 * cliente: no hay con qué armar una lista permitida.
 */
import { promises as dns } from 'node:dns';
import { BlockList, isIP } from 'node:net';
import { AppError } from './errors.js';

// IANA "Special-Purpose Address Registry" — loopback, privadas RFC1918,
// link-local (incluye el endpoint de metadata de AWS/GCP/Azure
// 169.254.169.254), CGNAT, multicast, reservado, broadcast, rangos de
// documentación/benchmarking.
const IPV4_BLOCKED_RANGES: Array<[string, number]> = [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['168.63.129.16', 32], // servicio interno de Azure: es una IP pública que responde solo dentro de la nube
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24], // retransmisión 6to4 (obsoleta)
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
  ['255.255.255.255', 32],
];

const IPV6_BLOCKED_RANGES: Array<[string, number]> = [
  ['::', 96], // unspecified, loopback y las "IPv4-compatible" (`::7f00:1`)
  // Llevan una IPv4 dentro, que podría ser privada.
  ['::ffff:0:0:0', 96], // IPv4 traducida (SIIT)
  ['64:ff9b::', 96], // NAT64
  ['64:ff9b:1::', 48], // NAT64 de uso local
  ['2002::', 16], // 6to4
  ['100::', 64], // descarte
  ['2001::', 23], // asignaciones de protocolo del IETF, con Teredo
  ['2001:db8::', 32], // documentación
  ['3fff::', 20], // documentación
  ['5f00::', 16], // identificadores de SRv6
  ['fc00::', 7], // unique local
  ['fe80::', 10], // link-local
  ['fec0::', 10], // site-local (obsoleto)
  ['ff00::', 8], // multicast
];

// `BlockList` compara por valor, no por texto, y aplica las reglas IPv4 también
// a las IPv6 "IPv4-mapped". Importa porque `new URL` reescribe
// `[::ffff:127.0.0.1]` como `[::ffff:7f00:1]`.
const blockList = new BlockList();
for (const [base, bits] of IPV4_BLOCKED_RANGES) blockList.addSubnet(base, bits, 'ipv4');
for (const [base, bits] of IPV6_BLOCKED_RANGES) blockList.addSubnet(base, bits, 'ipv6');

function isBlockedIp(ip: string, family: number): boolean {
  if (isIP(ip) !== family || ip.includes('%')) return true; // no se pudo interpretar → fail closed
  return blockList.check(ip, family === 6 ? 'ipv6' : 'ipv4');
}

/**
 * Devuelve las direcciones de `hostname` (sin corchetes) solo si TODAS son
 * públicas; si no, lanza `AppError('VALIDATION_ERROR', ...)`. El proxy de salida
 * del navegador (`browser/navigation-guard.ts`) se conecta a estas mismas
 * direcciones, sin volver a resolver el nombre.
 */
export async function resolvePublicAddresses(hostname: string): Promise<Array<{ address: string; family: number }>> {
  const literalFamily = isIP(hostname);
  if (literalFamily !== 0) {
    if (isBlockedIp(hostname, literalFamily)) {
      throw new AppError('VALIDATION_ERROR', `"${hostname}" es una dirección IP privada. No se admite.`);
    }
    return [{ address: hostname, family: literalFamily }];
  }

  let addresses: Array<{ address: string; family: number }>;
  try {
    addresses = await dns.lookup(hostname, { all: true, verbatim: true });
  } catch {
    throw new AppError('VALIDATION_ERROR', `No se pudo resolver el dominio "${hostname}".`);
  }

  if (addresses.length === 0 || addresses.some((entry) => isBlockedIp(entry.address, entry.family))) {
    throw new AppError('VALIDATION_ERROR', `El dominio "${hostname}" resuelve a una dirección privada. No se admite.`);
  }
  return addresses;
}

/**
 * Lanza `AppError('VALIDATION_ERROR', ...)` si `rawUrl` no es una URL
 * http(s) pública — protocolo distinto, o el hostname resuelve (total o
 * parcialmente) a una IP privada/reservada. Falla cerrado ante cualquier
 * ambigüedad (URL inválida, DNS que no resuelve, IP no parseable).
 */
export async function assertPublicHttpUrl(rawUrl: string): Promise<void> {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new AppError('VALIDATION_ERROR', `La URL "${rawUrl}" no es válida.`);
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new AppError('VALIDATION_ERROR', `Protocolo no permitido en "${rawUrl}": solo se admite http/https.`);
  }

  // `URL.hostname` devuelve un host IPv6 CON corchetes (`[::1]`) — `net.isIP`
  // espera la forma sin corchetes, hay que sacarlos antes de chequear.
  const hostname =
    url.hostname.startsWith('[') && url.hostname.endsWith(']') ? url.hostname.slice(1, -1) : url.hostname;
  await resolvePublicAddresses(hostname);
}
