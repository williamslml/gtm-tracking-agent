/**
 * Rutas del sandbox para la lista de propiedades, su ciclo de vida y sus accesos.
 */
import type { PropertyRole } from '../types';
import { state } from './store';
import { type DemoRequest, UNHANDLED } from './request';
import { demoPlatformRequest } from './platforms';
import { ensureArray, moveRecordKey } from './helpers';
import { currentTagPlacementPolicy } from './tag-placement';
import type { ContainerRoleInput, ContainerRoleRecord } from '../../hooks/use-container-role';

/** Sin rol confirmado; el alcance sale del dominio de la propiedad. */
export function demoDefaultRole(alias: string): ContainerRoleRecord {
  const baseUrl = state.properties.find((property) => property.alias === alias)?.baseUrl ?? null;
  let host: string | null = null;
  try {
    host = baseUrl ? new URL(baseUrl).hostname.replace(/^www\./, '') : null;
  } catch {
    host = null;
  }
  return { propertyAlias: alias, roles: [], confirmed: false, confirmedAt: null, confirmedBy: null, scope: { type: 'domain', host, routes: [] }, receivesFrom: [] };
}

/** Lista de propiedades activas y desconectadas. */
export function handlePropertyList({ method, pathname }: DemoRequest): unknown {
  // GET /properties — Fase 6 de la auditoría del sandbox: espejo de
  // listAccessibleProperties (src/access/property-access.ts), que hace un
  // INNER JOIN contra property_access — solo devuelve propiedades donde el
  // usuario tiene algún accessGrant. Antes devolvía `state.properties` tal
  // cual, desenganchado de `accessGrants` (con el seed actual da el mismo
  // resultado, las 2 tienen su grant admin — pero si algún día se simula un
  // rol sin acceso a una propiedad puntual, esto ya lo respeta en vez de
  // mostrarla siempre).
  if (method === 'GET' && pathname === '/properties') {
    return state.properties.filter((property) =>
      ensureArray(state.accessGrants, property.alias).some((grant) => grant.userId === 'demo-user')
    );
  }

  // GET /properties/disconnected — el sandbox conserva el registro completo de
  // la propiedad desconectada (ver POST .../disconnect más abajo) y acá lo
  // baja a la forma que espera la UI (useDisconnectedProperties).
  if (method === 'GET' && pathname === '/properties/disconnected') {
    return state.disconnectedProperties.map((property) => ({
      alias: property.alias,
      accountId: property.accountId,
      containerId: property.containerId,
      daysUntilDeletion: 90,
    }));
  }
  return UNHANDLED;
}

/** Ciclo de vida de una propiedad: desconectar, reconectar, renombrar, datos básicos, SDK y plataformas. */
export function handlePropertyLifecycle({ method, body, seg }: DemoRequest): unknown {
  if (seg[0] !== 'properties' || !seg[1]) return UNHANDLED;
  const alias = decodeURIComponent(seg[1]);

  // POST /properties/:alias/disconnect — espejo de src/gtm/routes.ts: la
  // saca de la lista "activas" pero nunca borra el estado del alias (queda
  // intacto para que reconectar la devuelva tal cual). revokeFailures []
  // porque en sandbox no hay acceso GTM real que revocar.
  if (method === 'POST' && seg[2] === 'disconnect') {
    const property = state.properties.find((candidate) => candidate.alias === alias);
    if (!property) throw new Error(`Propiedad "${alias}" no está conectada`);
    state.properties = state.properties.filter((candidate) => candidate.alias !== alias);
    if (!state.disconnectedProperties.some((candidate) => candidate.alias === alias)) {
      state.disconnectedProperties.push(property);
    }
    return { property, revokeFailures: [] };
  }

  // POST /properties/:alias/reconnect — vuelve a la lista activa tal cual
  // estaba; el resto del estado nunca se tocó al desconectar.
  if (method === 'POST' && seg[2] === 'reconnect') {
    const property = state.disconnectedProperties.find((candidate) => candidate.alias === alias);
    if (!property) throw new Error(`Propiedad "${alias}" no está desconectada`);
    state.disconnectedProperties = state.disconnectedProperties.filter((candidate) => candidate.alias !== alias);
    state.properties.push(property);
    return property;
  }

  // POST /properties/:alias/rename — espejo de src/gtm/property-rename.ts:
  // repuntea el alias en TODAS las colecciones que lo usan (no solo la lista).
  if (method === 'POST' && seg[2] === 'rename') {
    const newAlias = String(body?.newAlias ?? '').trim();
    if (!newAlias) throw new Error('El nuevo alias no puede quedar vacío');
    if (newAlias === alias) throw new Error('El nuevo alias tiene que ser distinto del actual');
    if (state.properties.some((candidate) => candidate.alias === newAlias)) {
      throw new Error(`Ya existe una propiedad con el alias "${newAlias}"`);
    }
    state.properties = state.properties.map((candidate) =>
      candidate.alias === alias ? { ...candidate, alias: newAlias } : candidate
    );
    state.disconnectedProperties = state.disconnectedProperties.map((candidate) =>
      candidate.alias === alias ? { ...candidate, alias: newAlias } : candidate
    );
    moveRecordKey(state.workspaces, alias, newAlias);
    moveRecordKey(state.pendingItems, alias, newAlias);
    moveRecordKey(state.publishHistory, alias, newAlias);
    moveRecordKey(state.eventContracts, alias, newAlias);
    moveRecordKey(state.rejections, alias, newAlias);
    moveRecordKey(state.accessGrants, alias, newAlias);
    moveRecordKey(state.liveContainers, alias, newAlias);
    moveRecordKey(state.workspaceContainers, alias, newAlias);
    moveRecordKey(state.liveHistory, alias, newAlias);
    moveRecordKey(state.unmanagedAgentEntities, alias, newAlias);
    moveRecordKey(state.liveVersionIds, alias, newAlias);
    moveRecordKey(state.liveVersionHistory, alias, newAlias);
    moveRecordKey(state.ga4Mappings, alias, newAlias);
    for (const row of state.catalogRows) {
      if (row.propertyAlias === alias) row.propertyAlias = newAlias;
    }
    for (const list of Object.values(state.eventContracts)) {
      for (const contract of list) {
        if (contract.emitterProperty === alias) contract.emitterProperty = newAlias;
        if (contract.receiverProperty === alias) contract.receiverProperty = newAlias;
      }
    }
    return state.properties.find((candidate) => candidate.alias === newAlias)!;
  }

  // POST /properties/:alias/base-url — editar el dominio desde el popup de
  // detalles (pedido explícito). Idéntico al backend real: un reemplazo
  // directo, sin ninguna cascada (a diferencia de rename, base_url no es
  // clave de nada más en el estado del sandbox).
  if (method === 'POST' && seg[2] === 'base-url') {
    const newBaseUrl = String(body?.baseUrl ?? '').trim();
    if (!newBaseUrl) throw new Error('Ingresa una URL válida, por ejemplo https://tusitio.com.');
    state.properties = state.properties.map((candidate) =>
      candidate.alias === alias ? { ...candidate, baseUrl: newBaseUrl } : candidate
    );
    return state.properties.find((candidate) => candidate.alias === alias)!;
  }

  // POST /properties/:alias/description — editar la descripción desde el
  // popup de detalles (GAP-3). Misma validación
  // que descriptionBodySchema en src/gtm/routes.ts (z.string().max(2000)):
  // string opcional-vacío, tope de 2000. Idéntico al backend: un reemplazo
  // directo, sin cascadas.
  if (method === 'POST' && seg[2] === 'description') {
    const description = typeof body?.description === 'string' ? body.description : '';
    if (description.length > 2000) throw new Error('La descripción no puede superar los 2000 caracteres');
    state.properties = state.properties.map((candidate) =>
      candidate.alias === alias ? { ...candidate, description } : candidate
    );
    return state.properties.find((candidate) => candidate.alias === alias)!;
  }

  // GET/POST /properties/:alias/sdk-install — badge "Instalado"/"No
  // instalado" + botón "Verificar SDK" del popup de detalles (pedido
  // explícito, tras el bug real de instalación silenciosa fallida y el
  // pedido de mostrar el estado real sin depender del botón — ver
  // gtm/tracking-sdk-install.ts). Simulado con estado real en memoria
  // (`sdkInstalledAliases`, vacío al sembrar): ninguna propiedad demo
  // arranca instalada, así que el badge parte en "No instalado" y pasa a
  // "Instalado" recién después de apretar el botón — mismo comportamiento
  // observable que el real, sin Playwright/GTM (nunca
  // `sdk-not-configured`/`installed-not-published`, que dependen de
  // estado real de GTM que este sandbox no modela).
  // Rol y alcance del contenedor (src/gtm/container-role-routes.ts), en memoria.
  if (seg[2] === 'container-role' && (method === 'GET' || method === 'PUT')) {
    if (method === 'PUT') {
      const input = body as unknown as ContainerRoleInput;
      state.containerRoles[alias] = {
        propertyAlias: alias,
        roles: input.roles,
        confirmed: true,
        confirmedAt: new Date().toISOString(),
        confirmedBy: 'demo@ejemplo.com',
        scope: { type: input.scope.type, host: input.scope.host, routes: input.scope.routes },
        receivesFrom: input.roles.includes('tracking') ? input.receivesFrom : [],
      };
      // El paso de alta manda también los estilos: se guardan antes de decidir el SDK.
      if (input.taggingStyles?.length) {
        const taggingStyles = (['sdk', 'native'] as const).filter((style) => input.taggingStyles!.includes(style));
        state.properties = state.properties.map((candidate) => (candidate.alias === alias ? { ...candidate, taggingStyles } : candidate));
      }
    }
    return state.containerRoles[alias] ?? demoDefaultRole(alias);
  }
  // Detección: el sandbox no abre el sitio; sugiere constructor de todo el dominio.
  if (method === 'POST' && seg[2] === 'container-detection') {
    const scope = demoDefaultRole(alias).scope;
    return {
      pages: [{ url: `https://${scope.host ?? 'sitio.demo'}/`, path: '/', containerIds: ['GTM-DEMO'], platforms: [] }],
      containers: [
        {
          containerPublicId: 'GTM-DEMO',
          managed: true,
          propertyAlias: alias,
          suggestedRoles: ['builder'],
          reasons: ['Es el único contenedor del sitio.'],
          scope,
          loadsOn: ['/'],
          receivesFrom: [],
          currentRoles: state.containerRoles[alias]?.roles ?? [],
          currentRoleConfirmed: state.containerRoles[alias]?.confirmed ?? false,
        },
      ],
      platforms: [],
      warnings: [],
    };
  }

  // Un contenedor solo de tracking (o el receptor de un par) nunca lleva el SDK (src/gtm/tracking-sdk-hub.ts).
  const policy = currentTagPlacementPolicy();
  const demoRoles = state.containerRoles[alias]?.roles ?? [];
  const isHub =
    (demoRoles.includes('tracking') && !demoRoles.includes('builder')) ||
    (policy?.mode === 'split_by_type' && policy.pairs.some((pair) => pair.listenerProperty === alias));
  if (isHub && seg[2] === 'sdk-install' && (method === 'GET' || method === 'POST')) {
    return { status: 'not-needed-hub' as const };
  }

  // POST /properties/:alias/tagging-styles y GET .../tagging-styles/suggestion
  // — mismas reglas que el backend (gtm/routes.ts y gtm/tagging-style.ts):
  // al menos un estilo, sin repetidos y en orden canónico. La sugerencia del
  // sandbox es fija (no hay contenedor real que analizar).
  if (method === 'POST' && seg[2] === 'tagging-styles' && !seg[3]) {
    const requested: unknown[] = Array.isArray(body?.styles) ? body.styles : [];
    if (requested.some((style) => style !== 'sdk' && style !== 'native')) throw new Error('Forma de etiquetar desconocida');
    const taggingStyles = (['sdk', 'native'] as const).filter((style) => requested.includes(style));
    if (taggingStyles.length === 0) throw new Error('Elige al menos una forma de etiquetar');
    state.properties = state.properties.map((candidate) => (candidate.alias === alias ? { ...candidate, taggingStyles } : candidate));
    return state.properties.find((candidate) => candidate.alias === alias)!;
  }
  if (method === 'GET' && seg[2] === 'tagging-styles' && seg[3] === 'suggestion') {
    const property = state.properties.find((candidate) => candidate.alias === alias);
    return {
      sdkInstalled: state.sdkInstalledAliases.has(alias),
      sdkEventCount: 2,
      nativeEventCount: 3,
      nativeExamples: [{ tagName: 'GA4 - Custom - clic_whatsapp', eventName: 'clic_whatsapp', triggerType: 'click' }],
      suggestedStyles: ['sdk', 'native'],
      allowedStyles: property?.taggingStyles ?? ['sdk'],
      liveVersionRead: true,
    };
  }

  if (method === 'GET' && seg[2] === 'sdk-install') {
    const property = state.properties.find((candidate) => candidate.alias === alias);
    if (property && !property.taggingStyles.includes('sdk')) return { status: 'not-needed' as const };
    return { status: state.sdkInstalledAliases.has(alias) ? ('installed' as const) : ('not-installed' as const) };
  }
  if (method === 'POST' && seg[2] === 'sdk-install') {
    const property = state.properties.find((candidate) => candidate.alias === alias);
    if (property && !property.taggingStyles.includes('sdk')) return { status: 'not-needed' as const };
    state.sdkInstalledAliases.add(alias);
    return { status: 'installed-and-published' as const, tagId: 'demo-sdk-tag', containerVersionId: 'demo-sdk-version' };
  }

  // GET /properties/:alias/sdk-install-options — mismo shape que el real
  // (`gtm/platform-status-routes.ts`), con fragmentos de ejemplo.
  if (method === 'GET' && seg[2] === 'sdk-install-options') {
    return {
      gtmTagHtml: '<script>/* SDK de seguimiento (ejemplo del modo demo) */</script>',
      headSnippet: '<script async src="https://sdk.example.com/tracking.js"></script>',
    };
  }

  if (seg[2]?.startsWith('platform-')) return demoPlatformRequest(method, alias, seg, body);
  return UNHANDLED;
}

/** Accesos por propiedad. */
export function handlePropertyAccess({ method, body, seg }: DemoRequest): unknown {
  if (seg[0] !== 'properties' || !seg[1]) return UNHANDLED;
  const alias = decodeURIComponent(seg[1]);

  // GET/POST/DELETE /properties/:alias/access[/:userId]
  // Fase 5 de la auditoría del sandbox: se evaluó agregar "solo miembros de la
  // organización" (como grantPropertyAccess en src/access/property-access.ts)
  // pero NO es implementable de verdad acá sin romper la regla de la
  // cabecera del archivo ("Better Auth va directo por authClient, no por
  // este router") — el roster real de la organización vive en Better Auth,
  // no en este estado, y este router no hace llamadas propias al backend
  // real. Como el formulario de members-panel.tsx solo deja elegir userIds
  // de `activeOrganization.members` (dato real) para empezar, el body que
  // llega acá siempre corresponde a un miembro real de todos modos —
  // simplificación aceptada, no un check fingido. El email sintetizado
  // (`demo-<id>@ejemplo.com`) sigue así por el mismo motivo: el body real
  // solo trae userId, nunca el email (lo resuelve el JOIN de
  // listPropertyAccessGrants del lado del backend).
  if (seg[2] === 'access') {
    const list = ensureArray(state.accessGrants, alias);
    if (method === 'GET') return list;
    if (method === 'POST') {
      const userId = String(body?.userId ?? '');
      const role = body?.role as PropertyRole;
      const existing = list.find((g) => g.userId === userId);
      if (existing) existing.role = role;
      else list.push({ userId, email: `demo-${userId.slice(0, 6)}@ejemplo.com`, role });
      return list;
    }
    if (method === 'DELETE' && seg[3]) {
      const userId = decodeURIComponent(seg[3]);
      state.accessGrants[alias] = list.filter((g) => g.userId !== userId);
      return state.accessGrants[alias];
    }
  }
  return UNHANDLED;
}
