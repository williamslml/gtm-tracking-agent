/**
 * Rutas del sandbox para lecturas neutras de organización, su borrado y la política de ubicación de tags.
 */
import type { TagPlacementPair, TagPlacementPolicy } from '../../hooks/use-tag-placement-policy';
import { state } from './store';
import { type DemoRequest, UNHANDLED } from './request';
import { persistTagPlacementPolicy, currentTagPlacementPolicy } from './tag-placement';
import { demoDefaultRole } from './properties';

/** Lecturas neutras de organización, borrado de organización y política de ubicación de tags. */
export function handleOrganizations({ method, pathname, body, seg }: DemoRequest): unknown {
  // GET/PUT /organizations/active/tag-placement-policy (espejo de
  // src/gtm/tag-placement-policy.ts — mismo default 'independent' sin fila,
  // misma validación de split_by_type en el PUT).
  // Lecturas NEUTRAS de organización (ver cabecera): la identidad real viaja por
  // Better Auth (useActiveOrganization), pero estos endpoints HTTP de
  // rol/cuentas no pueden conocer la organización real desde acá. Devolver un
  // rol inventado habilitaría acciones reales de organización dentro del
  // sandbox (renombrar/eliminar van por Better Auth), así que mejor vacías:
  // el sidebar cae a un badge neutro y las acciones de org quedan ocultas.
  if (method === 'GET' && pathname === '/organizations/my-roles') {
    return [] as Array<{ organizationId: string; role: string }>;
  }
  if (method === 'GET' && pathname === '/organizations/active-property-counts') {
    return {};
  }

  // GET /organizations/active/google-connection — Fase 3 de la auditoría del
  // sandbox: mismo criterio neutro de arriba, "sin conectar" real en vez de
  // 501 (antes tirado por el catch-all, `OrganizationGoogleConnectionCard`
  // devolvía null en el loading indefinidamente en vez de mostrar el estado
  // "Sin cuenta de Google conectada"). POST/DELETE y `dependent-properties`
  // quedan afuera a propósito — dependen del wizard de onboarding (Fase 4 de
  // la auditoría del sandbox), simularlos acá sin esa decisión primero inventaría
  // una conexión falsa que habilitaría acciones reales.
  if (method === 'GET' && pathname === '/organizations/active/google-connection') {
    return { connected: false as const };
  }

  // GET /auth-extra/google-account — cuenta de Google de LOGIN personal
  // (`account-panel.tsx`, `/account`), no la de la organización (arriba).
  // Mismo criterio neutro: "sin vincular" real en vez de un 501 del
  // catch-all. Encontrado al auditar la paridad del sandbox después de
  // construir `/account` (2026-09-15) — antes esta ruta no tenía handler
  // porque `auth-extra/*` solo se llamaba desde pantallas de auth fuera del
  // sandbox; `/account` sí es una pantalla real del producto. Nunca "true":
  // inventar una vinculación habilitaría el botón "Desvincular"
  // (`POST .../unlink`, sin simular) para una cuenta de Google que no existe.
  if (method === 'GET' && pathname === '/auth-extra/google-account') {
    return { connected: false as const };
  }

  // GET /config/auth-providers — mismo shape real que
  // src/auth/public-config-routes.ts (`{ google, googleOrgAdmin }`), ambos en
  // `false`: el sandbox nunca simula OAuth de verdad.
  if (method === 'GET' && pathname === '/config/auth-providers') {
    return { google: false, googleOrgAdmin: false };
  }

  // GET/POST/DELETE /organizations/:id/deletion-status|deletion-request —
  // Fase 3. El sandbox no distingue organizaciones por id real (un solo
  // estado compartido, `state.organizationDeletionRequest`, igual criterio
  // que `tagPlacementPolicy`) — espejo de src/auth/organization-deletion.ts.
  if (seg[0] === 'organizations' && seg[2] === 'deletion-status' && method === 'GET') {
    const propertyCount = state.properties.length + state.disconnectedProperties.length;
    if (!state.organizationDeletionRequest) {
      return { pendingDeletion: false, requestedAt: null, daysUntilDeletion: null, propertyCount };
    }
    const elapsedDays =
      (Date.now() - new Date(state.organizationDeletionRequest.requestedAt).getTime()) / (24 * 60 * 60 * 1000);
    const daysUntilDeletion = Math.max(0, Math.ceil(90 - elapsedDays));
    return {
      pendingDeletion: true,
      requestedAt: state.organizationDeletionRequest.requestedAt,
      daysUntilDeletion,
      propertyCount,
    };
  }
  if (seg[0] === 'organizations' && seg[2] === 'deletion-request') {
    if (method === 'POST') {
      const propertyCount = state.properties.length + state.disconnectedProperties.length;
      if (propertyCount === 0) return { deleted: true as const };
      // Igual que el backend real: pedir la eliminación desconecta ahora
      // mismo las propiedades conectadas (nunca las borra) — el cron de 90
      // días no existe en un estado que se resetea al reactivar el sandbox.
      const disconnected = state.properties.map((property) => property.alias);
      state.disconnectedProperties.push(...state.properties);
      state.properties = [];
      const requestedAt = new Date().toISOString();
      state.organizationDeletionRequest = { requestedAt };
      return { deleted: false as const, requestedAt, daysUntilDeletion: 90, disconnected, revokeFailures: [] };
    }
    if (method === 'DELETE') {
      // Nunca reconecta lo que se desconectó al pedir la eliminación —
      // decisión explícita, mismo criterio que cancelOrganizationDeletion.
      state.organizationDeletionRequest = null;
      return { cancelled: true as const };
    }
  }

  if (seg[0] === 'organizations' && seg[1] === 'active' && seg[2] === 'container-roles' && method === 'GET') {
    return {
      roles: state.properties.map((property) => state.containerRoles[property.alias] ?? demoDefaultRole(property.alias)),
      conflicts: [],
    };
  }

  if (seg[0] === 'organizations' && seg[1] === 'active' && seg[2] === 'tag-placement-policy') {
    const DEFAULT_POLICY: TagPlacementPolicy = { mode: 'independent', pairs: [] };
    if (method === 'GET') return currentTagPlacementPolicy() ?? DEFAULT_POLICY;
    if (method === 'PUT') {
      const input = body as { mode?: string; pairs?: TagPlacementPair[] } | undefined;
      if (input?.mode === 'split_by_type') {
        const pairs = input.pairs ?? [];
        if (pairs.length === 0) {
          throw new Error('split_by_type necesita al menos un par de propiedades');
        }
        const seen = new Set<string>();
        pairs.forEach((pair, index) => {
          if (!pair.customHtmlProperty || !pair.listenerProperty) {
            throw new Error(`El par ${index + 1} necesita customHtmlProperty y listenerProperty`);
          }
          if (pair.customHtmlProperty === pair.listenerProperty) {
            throw new Error(
              `En el par ${index + 1}, customHtmlProperty y listenerProperty tienen que ser propiedades distintas`
            );
          }
          for (const alias of [pair.customHtmlProperty, pair.listenerProperty]) {
            if (seen.has(alias)) {
              throw new Error('Una propiedad no puede repetirse entre pares de split_by_type.');
            }
            seen.add(alias);
          }
        });
      }
      state.tagPlacementPolicy = {
        mode: (input?.mode as TagPlacementPolicy['mode']) ?? 'independent',
        pairs: input?.mode === 'split_by_type' ? (input.pairs ?? []) : [],
      };
      persistTagPlacementPolicy(state.tagPlacementPolicy);
      return state.tagPlacementPolicy;
    }
  }
  return UNHANDLED;
}
