/**
 * Links de QA manual FIRMADOS (ver ARCHITECTURE.md 7.7/7.8).
 *
 * El link de QA manual (`?tracker_qa=`) lo abre el navegador de un humano
 * contra el sitio real de un cliente, y `tracker-qa.js` registra el
 * `eventConfig` que trae ese payload. Sin firma, cualquiera que arme ese
 * base64 a mano puede inyectar eventos arbitrarios en el dataLayer de un
 * sitio ajeno (un `purchase` fabricado que después consumen GA4/Ads, por
 * ejemplo) con solo convencer a un visitante de abrir el link.
 *
 * Por qué la verificación pasa por el BACKEND y no por el SDK: `tracker-qa.js`
 * es JavaScript público servido por CDN — cualquier clave embebida ahí es
 * legible por cualquiera, así que una firma "verificada" en el cliente se
 * forja trivialmente. La única verificación real es la que hace quien guarda
 * el secreto (`QA_LINK_SECRET`, ver ENVIRONMENT.md): el módulo manda
 * payload + firma acá antes de registrar nada, y acá se recalcula el HMAC.
 *
 * En escritorio el backend corre en `127.0.0.1` y un sitio público no puede
 * llegar a él: firma con la clave Ed25519 de este equipo (`qa-signing-key.ts`)
 * y verifica el Worker del espacio con la clave pública registrada
 * (`POST /qa/verify`, apps/cloudflare/src/routes/qa.ts).
 *
 * Sin estado a propósito: no hay fila ni token guardado; el vencimiento viaja
 * DENTRO del payload firmado (`exp`), así que no se puede estirar sin
 * invalidar la firma. Un link vencido o forjado simplemente no verifica.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import { AppError } from '../lib/errors.js';
import { getQaSigningKey, signWithQaKey, verifyWithQaKey } from './qa-signing-key.js';

/** Modo escritorio: mismo criterio que `lib/desktop-auth.ts`, sin importar ese módulo (lee la base). */
export function isDesktopQaSigning(): boolean {
  return process.env.GTM_AGENT_DESKTOP_AUTH === 'enabled';
}

/** Vida corta: el humano abre el link en el momento, no se archiva. */
const LINK_TTL_MS = 10 * 60 * 1000;

export interface QaLinkPayload {
  baseUrl: string;
  expectedEvent: string;
  eventConfig: Record<string, unknown>;
  /** Vencimiento (epoch ms) — firmado, no se puede estirar sin invalidar la firma. */
  exp: number;
}

/** Payload de un link de selección visual (`?tracker_pick=`), firmado con el mismo mecanismo. */
export interface PickLinkPayload {
  id: string;
  triggerType: string;
  purpose: string;
  draftEventConfig?: Record<string, unknown> | null;
  /** Vencimiento (epoch ms). */
  exp: number;
}

function resolveSecret(): string {
  const raw = process.env.QA_LINK_SECRET;
  if (!raw) {
    throw new AppError(
      'CONFIG_ERROR',
      'QA_LINK_SECRET no está configurada. Genera una con `openssl rand -base64 32` (ver ENVIRONMENT.md).'
    );
  }
  return raw;
}

/**
 * JSON estable (claves ordenadas en profundidad): la firma no puede depender
 * del orden en que se serializaron las claves, o el mismo payload válido
 * verificaría distinto según cómo lo rearmó el cliente.
 */
export function canonicalize(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(canonicalize).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([key, val]) => `${JSON.stringify(key)}:${canonicalize(val)}`).join(',')}}`;
}

/**
 * Firma cualquier payload de link (`?tracker_qa=` o `?tracker_pick=`): no depende del shape, solo de que no lo toquen.
 *
 * En escritorio (`GTM_AGENT_DESKTOP_AUTH=enabled`) el backend corre en `127.0.0.1` y ningún sitio público puede
 * preguntarle por la firma: se firma con Ed25519 (`qa-signing-key.ts`) y verifica el Worker del espacio con la clave
 * pública registrada (`POST /qa/verify`). Fuera de escritorio, HMAC con `QA_LINK_SECRET` y verifica este backend.
 */
export function signPayload(payload: Record<string, unknown>): string {
  if (isDesktopQaSigning()) return signWithQaKey(canonicalize(payload));
  return createHmac('sha256', resolveSecret()).update(canonicalize(payload)).digest('base64url');
}

/**
 * Sobre base64url que viaja en la URL: `{ p: payload, s: firma }`.
 *
 * `legacyKeys` repite esos campos del payload al tope del sobre, para el SDK
 * ya desplegado (que todavía lee el formato viejo, sin verificar firma) —
 * compatibilidad transitoria: cuando el SDK firmado esté publicado y su cache
 * de 1 hora haya drenado, se puede dejar de pasar `legacyKeys`. No baja la
 * seguridad: el módulo NUEVO ignora esos campos y solo usa `p` después de que
 * el backend valide `s`.
 */
export function encodeSignedEnvelope(payload: Record<string, unknown>, legacyKeys: string[] = []): string {
  const envelope: Record<string, unknown> = { p: payload, s: signPayload(payload) };
  // `k`: qué clave firmó (solo escritorio), para que el Worker del espacio sepa contra cuál verificar.
  if (isDesktopQaSigning()) envelope.k = getQaSigningKey().keyId;
  for (const key of legacyKeys) envelope[key] = payload[key];
  return Buffer.from(JSON.stringify(envelope), 'utf-8').toString('base64url');
}

/**
 * `false` para cualquier payload vencido o con firma que no coincide — nunca
 * lanza por eso (el SDK simplemente no actúa). Sí lanza si falta el secreto
 * del servidor: eso es un error de configuración nuestro, no un intento del
 * cliente. No valida el shape del payload más allá de `exp`: cada link
 * (`tracker_qa`, `tracker_pick`) valida los campos que necesita quien lo
 * consume — acá lo único que se prueba es que el backend lo emitió y que no
 * venció.
 */
export function verifySignedPayload(payload: unknown, signature: unknown): boolean {
  if (typeof signature !== 'string' || signature.length === 0) return false;
  if (!payload || typeof payload !== 'object') return false;

  const candidate = payload as Record<string, unknown>;
  if (typeof candidate.exp !== 'number' || !Number.isFinite(candidate.exp)) return false;
  if (candidate.exp < Date.now()) return false;

  if (isDesktopQaSigning()) return verifyWithQaKey(canonicalize(candidate), signature);
  const expected = Buffer.from(signPayload(candidate));
  const received = Buffer.from(signature);
  return expected.length === received.length && timingSafeEqual(expected, received);
}

/** Payload + vencimiento del link de QA manual (ver `buildManualQaLink`). */
export function buildManualQaLink(input: {
  baseUrl: string;
  expectedEvent: string;
  eventConfig: Record<string, unknown>;
}): { link: string; expiresAt: Date } {
  const payload: QaLinkPayload & Record<string, unknown> = {
    baseUrl: input.baseUrl,
    expectedEvent: input.expectedEvent,
    eventConfig: input.eventConfig,
    exp: Date.now() + LINK_TTL_MS,
  };
  const url = new URL(input.baseUrl);
  url.searchParams.set('tracker_qa', encodeSignedEnvelope(payload, ['expectedEvent', 'eventConfig']));
  return { link: url.toString(), expiresAt: new Date(payload.exp) };
}
