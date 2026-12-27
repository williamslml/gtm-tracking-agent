/**
 * Helpers de scoring compartidos por los providers (ver tracking/types.ts).
 *
 * El puntaje es explícito y acumulativo para que la evidencia sea legible
 * (`host:google-analytics.com`, `path:/g/collect`, `param:tid`) y para que el
 * umbral haga un trabajo predecible:
 *
 * | señal                        | peso |
 * |------------------------------|------|
 * | host                         | 0.40 |
 * | path                         | 0.25 |
 * | parámetro clave (máx. 2)     | 0.15 c/u |
 * | señal extra (máx. libre)     | 0.05 c/u |
 *
 * Con eso: host+path = 0.65 (detectable, por encima del piso 0.6), y
 * host+path+2 params = 0.95 (confirmado). Un host suelto queda en 0.40 y **no**
 * se reporta: es la primera defensa contra falsos positivos.
 */
import type { ProviderMatch } from '../types.js';

const HOST_WEIGHT = 0.4;
const PATH_WEIGHT = 0.25;
const PARAM_WEIGHT = 0.15;
const MAX_PARAMS_SCORED = 2;
const EXTRA_WEIGHT = 0.05;

export interface ScoreInput {
  /** Host que matcheó (el fragmento de `hosts`), o `null`. */
  host: string | null;
  /** Fragmento de path que matcheó, o `null`. */
  path: string | null;
  /** Parámetros clave presentes y con la forma esperada. */
  params?: string[];
  /** Señales adicionales (prefijo con forma, path alternativo, etc.). */
  extras?: string[];
}

export function scoreMatch({ host, path, params = [], extras = [] }: ScoreInput): ProviderMatch {
  let confidence = 0;
  const matched: string[] = [];

  if (host) {
    confidence += HOST_WEIGHT;
    matched.push(`host:${host}`);
  }
  if (path) {
    confidence += PATH_WEIGHT;
    matched.push(`path:${path}`);
  }
  for (const param of params.slice(0, MAX_PARAMS_SCORED)) {
    confidence += PARAM_WEIGHT;
    matched.push(`param:${param}`);
  }
  for (const extra of extras) {
    confidence += EXTRA_WEIGHT;
    matched.push(extra);
  }

  return { confidence: Math.min(Number(confidence.toFixed(2)), 1), matched };
}

/** ¿El hostname pertenece a alguno de los hosts del provider? Devuelve el que matcheó. */
export function matchHost(hosts: readonly string[], hostname: string): string | null {
  const host = hostname.toLowerCase();
  for (const candidate of hosts) {
    const value = candidate.toLowerCase();
    if (host === value || host.endsWith(`.${value}`)) return candidate;
  }
  return null;
}

/** ¿El pathname incluye alguno de los fragmentos? Devuelve el que matcheó. */
export function matchPath(paths: readonly string[], pathname: string): string | null {
  const path = pathname.toLowerCase();
  for (const candidate of paths) {
    if (path.includes(candidate.toLowerCase())) return candidate;
  }
  return null;
}

/** Parámetros presentes que cumplen su regla (forma del valor). */
export function matchParams(
  params: Record<string, string>,
  rules: Record<string, RegExp>
): string[] {
  const matched: string[] = [];
  for (const [key, rule] of Object.entries(rules)) {
    const value = params[key];
    if (value === undefined || value === '') continue;
    if (rule.test(value)) matched.push(key);
  }
  return matched;
}

/** Solo los parámetros pedidos que vinieron en el hit. */
export function pick(params: Record<string, string>, keys: readonly string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of keys) if (params[key] !== undefined) out[key] = params[key];
  return out;
}

export function hostnameOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return '';
  }
}

export function pathnameOf(url: string): string {
  try {
    return new URL(url).pathname;
  } catch {
    return '';
  }
}

/** Primer valor no vacío entre varias claves (los vendors renombran campos). */
export function firstParam(params: Record<string, string>, keys: readonly string[]): string | null {
  for (const key of keys) {
    const value = params[key];
    if (value !== undefined && value !== '') return value;
  }
  return null;
}
