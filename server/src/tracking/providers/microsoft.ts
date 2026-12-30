/**
 * Providers de Microsoft: Bing/UET y Clarity (ver tracking/types.ts).
 *
 * **Bing/UET** (`bat.bing.com/action/0`): tag nativo. Cuenta = `ti` (UET Tag ID),
 * evento = `ea` (event action) con `ec`/`el`/`ev` (categoría/label/value).
 * Patrón y diccionario de Omnibug (MIT), verificado contra el export real de
 * nuestro catálogo (`baut`).
 *
 * **Clarity** (`clarity.ms/tag/<projectId>`): la carga de la librería trae el
 * Project ID en el PATH, que es la única parte confirmada con evidencia real
 * (Omnibug cubre solo `/tag/`). El endpoint de subida de datos (`/collect` u
 * otro) **queda marcado para verificar con un hit real** antes de confiar en él:
 * por eso ese caso entra con confianza baja y un problema explicativo, en vez de
 * afirmar algo que no comprobamos.
 */
import type { TrackingProvider } from '../types.js';
import { firstParam, matchHost, matchParams, matchPath, pathnameOf, scoreMatch, hostnameOf, pick } from './shared.js';

const BING_HOSTS = ['bat.bing.com'];

export const bingUetProvider: TrackingProvider = {
  platform: 'bing_uet',
  label: 'Bing/UET',
  category: 'advertising',
  hosts: BING_HOSTS,
  match(request, payload) {
    const host = matchHost(BING_HOSTS, hostnameOf(request.url));
    if (!host) return null;
    const path = matchPath(['/action'], pathnameOf(request.url));
    if (!path) return null;
    const params = matchParams(payload.params, { ti: /^\d{6,}$/, ea: /^[\w .:-]{2,}$/ });
    return scoreMatch({ host, path, params });
  },
  parse(_request, payload) {
    return {
      accountId: firstParam(payload.params, ['ti']),
      event: firstParam(payload.params, ['ea', 'evt']),
      params: pick(payload.params, ['ec', 'el', 'ev', 'gv', 'gc', 'p', 'seg', 'uetq']),
    };
  },
  validate(hit) {
    const problems: string[] = [];
    if (!hit.accountId) problems.push('El envío de Bing/UET no trae `ti` (UET Tag ID)');
    else if (!/^\d{6,}$/.test(hit.accountId)) problems.push(`UET Tag ID con forma inesperada: ${hit.accountId}`);
    return problems;
  },
};

const CLARITY_HOSTS = ['clarity.ms'];

export const clarityProvider: TrackingProvider = {
  platform: 'clarity',
  label: 'Clarity',
  category: 'replay',
  hosts: CLARITY_HOSTS,
  match(request, payload) {
    const host = matchHost(CLARITY_HOSTS, hostnameOf(request.url));
    if (!host) return null;
    const path = matchPath(['/tag/', '/collect'], pathnameOf(request.url));
    if (!path) return null;
    const extras: string[] = [];
    const accountFromPath = clarityAccountFromPath(request.url);
    if (accountFromPath) extras.push('project-id-en-path');
    const params = matchParams(payload.params, { projectId: /^[\w]{6,}$/, pid: /^[\w]{6,}$/ });
    return scoreMatch({ host, path, params, extras });
  },
  parse(request, payload) {
    return {
      accountId: firstParam(payload.params, ['projectId', 'pid']) ?? clarityAccountFromPath(request.url),
      // La carga de la librería no es un evento de negocio; el upload de datos
      // no tiene un nombre de evento documentado.
      event: pathnameOf(request.url).includes('/tag/') ? 'Library Load' : null,
      params: pick(payload.params, ['seq', 'start', 'duration', 'id', 'sid', 'uid']),
    };
  },
  validate(hit) {
    const problems: string[] = [];
    if (!hit.accountId) problems.push('El envío de Clarity no trae Project ID (ni en el path ni en parámetros)');
    if (!hit.request.url.includes('/tag/')) {
      problems.push(
        'Envío de Clarity fuera de `/tag/`: el endpoint de subida no está verificado con evidencia real todavía'
      );
    }
    return problems;
  },
};

/** `https://www.clarity.ms/tag/abcdef1234` → `abcdef1234`. */
function clarityAccountFromPath(url: string): string | null {
  const match = pathnameOf(url).match(/\/tag\/([^/?#]+)/);
  return match ? match[1] : null;
}
