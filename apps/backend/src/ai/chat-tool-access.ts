/**
 * Limita las herramientas del chat a las propiedades a las que la persona tiene acceso.
 */
import { type ToolSet } from 'ai';
import { extractPassedFlag } from './guardrail.js';
import { resolveAgentCredential, type ResolvedGtmCredential } from '../gtm/credentials.js';

/**
 * Únicas dos tools cuyo `propertyAlias` es OPCIONAL y va ANIDADO bajo
 * `filters`, no como campo plano (ver src/mcp/server.ts —
 * `inputSchema: { filters: catalogFiltersSchema }`, distinto del resto de
 * las tools que declaran `propertyAlias: z.string()` como campo plano).
 * Encontradas en la auditoría del plan de multitenancy como una fuga real:
 * sin este caso especial, pedirle al chat "el catálogo de todas las
 * propiedades" (sin mencionar ninguna) generaba una tool call con
 * `propertyAlias` ausente que el chequeo de abajo dejaba pasar sin
 * filtrar — devolvía filas de TODAS las propiedades del sistema, no solo
 * las del usuario. No hay forma de "acotar a mis N propiedades" en la
 * firma de la tool (toma un solo alias, no una lista) sin romper el
 * contrato de API.md, así que la decisión es fallar cerrado: sin
 * propertyAlias explícito, estas dos no corren — nunca "correr sin filtro".
 */
const CROSS_PROPERTY_TOOL_NAMES = new Set(['gtm_query_catalog', 'gtm_export_catalog']);

/**
 * Tools que solo leen — nunca mutan GTM ni ninguna tabla propia (revisadas
 * una por una contra src/mcp/tools/gtm.tools.ts, no por el nombre). Exigen
 * `viewer`+, igual que las rutas HTTP equivalentes (GET .../workspaces,
 * .../catalog, etc. — ver src/lib/authorize.ts). El resto de las tools
 * (crear/editar/pausar/versionar/sincronizar) exige `editor`+, porque
 * mutan de verdad. Ajustado en la auditoría: antes todo el chat pedía
 * `editor`+ parejo, y un usuario `viewer` no podía ni preguntarle al chat
 * qué tags tiene una propiedad, aunque sí puede verlo en las pantallas de
 * `ui/` — inconsistente con las rutas HTTP, sin ser un agujero (fallaba
 * cerrado, de más, no de menos).
 */
const READ_ONLY_TOOL_NAMES = new Set([
  'gtm_list_workspace_elements',
  'gtm_scan_existing_container',
  'gtm_find_entity_by_name',
  'gtm_get_workspace_status',
  'gtm_quick_preview_check',
  'gtm_query_catalog',
  'gtm_export_catalog',
  // Solo lee la versión publicada para decir cómo está etiquetado el contenedor.
  'gtm_detect_tagging_style',
  // No escribe nada en GTM — solo crea un token de un solo uso en nuestra
  // propia tabla (element_picks), mismo criterio de "no muta GTM" que el
  // resto de este set. Es la primera tool browser_* con propertyAlias en su
  // firma, así que es la primera que participa del gate de abajo (las demás
  // no tienen ningún dato ligado a una propiedad, ver docstring de
  // restrictToolsToAccessibleProperties).
  'browser_request_manual_pick',
]);

/**
 * Únicas tools que mutan una entidad EXISTENTE por id (`tagId`/`triggerId`/
 * `variableId`). Usadas por el gate de ambigüedad de abajo: si el id salió
 * como ambiguo de `gtm_find_entity_by_name` en este mismo turno, se rechaza.
 * Incluye las de delete — son igual de destructivas que update/pause.
 */
const MUTATING_BY_ID_TOOL_NAMES = new Set([
  'gtm_update_tag',
  'gtm_update_trigger',
  'gtm_pause_tag',
  'gtm_unpause_tag',
  'gtm_delete_tag',
  'gtm_delete_trigger',
  'gtm_delete_variable',
  // También mutan por id (auditoría 2026-09-19): sin esto, un id ambiguo de un
  // turno previo se podía adoptar o resolver sin que el gate lo frenara.
  'gtm_adopt_entity',
  'gtm_resolve_conflict',
]);

/** El id que revisa el gate de ambigüedad, sea de tag, trigger o variable. */
function mutatingEntityId(args: unknown): unknown {
  const ids = (args as { tagId?: unknown; triggerId?: unknown; variableId?: unknown; entityId?: unknown } | undefined) ?? {};
  return ids.tagId ?? ids.triggerId ?? ids.variableId ?? ids.entityId;
}

function extractPropertyAlias(toolName: string, args: unknown): unknown {
  if (CROSS_PROPERTY_TOOL_NAMES.has(toolName)) {
    return (args as { filters?: { propertyAlias?: unknown } } | undefined)?.filters?.propertyAlias;
  }
  return (args as { propertyAlias?: unknown } | undefined)?.propertyAlias;
}

/**
 * "Auditar el chat" del plan de multitenancy (M3) — la razón de ser de este
 * wrapper: un usuario con acceso solo a la propiedad A no puede lograr que
 * el modelo toque la propiedad B con solo pedírselo en el chat. Antes de
 * ejecutar cualquier tool cuyos args traigan un `propertyAlias` que no esté
 * entre las propiedades accesibles al nivel que le corresponde (`viewer`+
 * para lectura, `editor`+ para todo lo demás), devuelve un resultado de
 * error (mismo shape que un CallToolResult de MCP con isError) en vez de
 * ejecutarla — nunca se llega a tocar GTM.
 *
 * `activePropertyAliases`: cuando no es `null`, es una restricción ADICIONAL
 * (intersección, nunca unión) sobre el RBAC de siempre — las propiedades
 * que el usuario marcó en el selector del Chat para ESTA conversación. Una
 * propiedad a la que el usuario tiene acceso real pero que no marcó se
 * rechaza igual que una ajena, mismo mensaje, mismo código: la técnica no
 * distingue "no tienes permiso" de "no la elegiste para esta charla", y no
 * hace falta que distinga — las dos son "no toques esto ahora".
 *
 * También hace de gate de ambigüedad de entidades (ver plan de la sesión
 * que agregó esto): si `gtm_find_entity_by_name` devuelve `exactMatch: null`
 * con varias `similarMatches` en este turno, ningún `tagId` de esa lista
 * puede mutarse (`gtm_update_tag`/`gtm_pause_tag`/`gtm_unpause_tag`) hasta
 * el próximo mensaje del usuario — `stopWhen: stepCountIs(8)` corre todo el
 * turno de un tirón (streaming o no cambia solo cómo se ENTREGA la salida,
 * nunca el loop de multi-step en sí), así que "que el usuario aclare a
 * mitad de turno" no existe: la única forma real de "preguntar" es que el
 * modelo termine el turno con texto, sin más tool calls.
 */
/**
 * Tope de tamaño de un resultado de herramienta antes de reenviarlo al modelo.
 * Generoso a propósito: un `browser_find_element` o un listado normal pasan
 * enteros; sólo se recorta lo patológico (auditoría 2026-09-19).
 */
const MAX_TOOL_RESULT_CHARS = 60_000;

/**
 * Recorta el texto de un resultado de herramienta que excede el tope. Mantiene la
 * forma (`content`/`isError`) para no romper a quien lo consuma, y marca el corte
 * para que el modelo sepa que faltan datos.
 */
function recortarResultadoDeHerramienta(resultado: unknown): unknown {
  if (!resultado || typeof resultado !== 'object') return resultado;
  const serializado = JSON.stringify(resultado);
  if (!serializado || serializado.length <= MAX_TOOL_RESULT_CHARS) return resultado;
  const conContenido = resultado as { content?: unknown };
  if (!Array.isArray(conContenido.content)) return resultado;
  return {
    ...(resultado as Record<string, unknown>),
    content: (conContenido.content as Array<{ type?: string; text?: string }>).map((parte) =>
      parte?.type === 'text' && typeof parte.text === 'string' && parte.text.length > MAX_TOOL_RESULT_CHARS
        ? { ...parte, text: `${parte.text.slice(0, MAX_TOOL_RESULT_CHARS)}\n\n(resultado recortado por tamaño)` }
        : parte
    ),
  };
}

export function restrictToolsToAccessibleProperties(
  tools: ToolSet,
  viewableProperties: Set<string>,
  editableProperties: Set<string>,
  activePropertyAliases: Set<string> | null,
  userId: string
): ToolSet {
  function denied(reason: string) {
    return { content: [{ type: 'text', text: reason }], isError: true };
  }

  const effectiveViewable = activePropertyAliases
    ? new Set([...viewableProperties].filter((alias) => activePropertyAliases.has(alias)))
    : viewableProperties;
  const effectiveEditable = activePropertyAliases
    ? new Set([...editableProperties].filter((alias) => activePropertyAliases.has(alias)))
    : editableProperties;

  // Memoizado por propertyAlias durante ESTE turno (el Map se crea una vez
  // por llamada a restrictToolsToAccessibleProperties, es decir una vez por
  // runChatTurn) — evita resolver la misma credencial (DB + posible
  // refresh de Better Auth) de nuevo en cada paso de un turno de varios
  // pasos (stopWhen: stepCountIs(8)) que toca la misma propiedad repetidas veces.
  const credentialCache = new Map<string, Promise<ResolvedGtmCredential>>();
  function resolveCredentialCached(propertyAlias: string): Promise<ResolvedGtmCredential> {
    let cached = credentialCache.get(propertyAlias);
    if (!cached) {
      cached = resolveAgentCredential(propertyAlias);
      credentialCache.set(propertyAlias, cached);
    }
    return cached;
  }

  // Entidades que salieron ambiguas de gtm_find_entity_by_name en este
  // turno — nunca se "desambiguan" solas dentro del mismo turno, ni con una
  // búsqueda posterior más específica: fail-closed a propósito.
  const ambiguousEntityIds = new Set<string>();

  /**
   * Preview 1 validado en ESTE turno: lo enciende el resultado de
   * `browser_preview_event_config` con `passed: true`. Es la contraparte
   * estructural de la regla del prompt "no crees un tag que no pasó la
   * validación" (auditoría 2026-09-19).
   */
  let previewOkEnTurno = false;
  const GATED_BY_PREVIEW_TOOL_NAMES = new Set(['gtm_create_tag', 'gtm_register_pending_item']);
  const argsMencionanEvento = (args: unknown): boolean => {
    const texto = JSON.stringify(args ?? {});
    return texto.includes('eventConfig') || texto.includes('selector') || texto.includes('qaSpec');
  };

  return Object.fromEntries(
    Object.entries(tools).map(([name, tool]) => {
      const originalExecute = tool.execute;
      if (!originalExecute) return [name, tool];
      const isReadOnly = READ_ONLY_TOOL_NAMES.has(name);
      const allowedProperties = isReadOnly ? effectiveViewable : effectiveEditable;
      const minRoleLabel = isReadOnly ? 'viewer+' : 'editor+';
      const isCrossProperty = CROSS_PROPERTY_TOOL_NAMES.has(name);
      return [
        name,
        {
          ...tool,
          execute: (async (args: unknown, options: Parameters<typeof originalExecute>[1]) => {
            const propertyAlias = extractPropertyAlias(name, args);
            if (typeof propertyAlias === 'string') {
              if (!allowedProperties.has(propertyAlias)) {
                // El alias se compara siempre literal, igual que el RBAC por
                // propiedad (`eq(property_access.propertyAlias, alias)`): un
                // slug como "sitio-de-prueba" no encuentra "Sitio de prueba".
                // Sin este aviso el modelo leía el rechazo como una falla ajena
                // y le decía al usuario "la conexión con Google Tag Manager no
                // está disponible" — hallazgo real (2026-09-16).
                const slugify = (value: string) => value.toLowerCase().trim().replace(/[\s_-]+/g, '-');
                const closeMatch = [...(activePropertyAliases ?? viewableProperties)].find(
                  (alias) => alias !== propertyAlias && slugify(alias) === slugify(propertyAlias)
                );
                const reason =
                  activePropertyAliases &&
                  viewableProperties.has(propertyAlias) &&
                  !activePropertyAliases.has(propertyAlias)
                    ? `"${propertyAlias}" no está entre las propiedades elegidas para esta conversación. Márcala en el selector del chat si quieres trabajar sobre ella aquí.`
                    : closeMatch
                      ? `El alias "${propertyAlias}" no existe. El alias real es "${closeMatch}", y se compara literal, respetando mayúsculas, espacios y guiones.`
                      : `No tienes permiso de ${minRoleLabel} sobre la propiedad "${propertyAlias}" (el alias se compara literal: respeta mayúsculas, espacios y guiones)`;
                return denied(reason);
              }
            } else if (isCrossProperty) {
              // Sin propertyAlias, esta tool consultaría TODAS las propiedades
              // del sistema, no solo las accesibles — nunca correrla así.
              return denied('Especifica de qué propiedad quieres el catálogo, porque no puedo consultar todas a la vez.');
            }

            if (MUTATING_BY_ID_TOOL_NAMES.has(name)) {
              const entityId = mutatingEntityId(args);
              if (typeof entityId === 'string' && ambiguousEntityIds.has(entityId)) {
                return denied(
                  'Esta entidad salió ambigua en una búsqueda anterior de esta misma conversación (varios nombres parecidos, sin coincidencia exacta) — no se puede modificar sin que el usuario confirme cuál es. Termina tu respuesta preguntándole cuál, en vez de intentar otra vez.'
                );
              }
            }

            let finalArgs = args;
            if (typeof propertyAlias === 'string' && !isCrossProperty) {
              // Plumbing de credencial (Login con Google + OAuth self-service por
              // organización) — resuelto ACÁ, en el
              // proceso principal (Better Auth vive acá, el proceso hijo del
              // MCP no), e inyectado SIEMPRE al final del spread, así
              // sobrescribe cualquier `credential` que el modelo haya podido
              // incluir en su tool call — mismo principio de "nunca confiar
              // en un valor de seguridad que venga del modelo" que ya rige
              // approvalRecordId (ver src/approval/store.ts). Las tools de
              // catálogo (cross-property) no lo necesitan — no tocan GTM en
              // vivo, son lecturas del catálogo local.
              const credential = await resolveCredentialCached(propertyAlias);
              finalArgs = { ...(args as Record<string, unknown>), credential };
            }
            if (name === 'gtm_export_catalog') {
              // El archivo queda a nombre de quien conversa, nunca del que diga el modelo.
              const current = finalArgs as { filters?: Record<string, unknown> };
              finalArgs = { ...current, filters: { ...(current.filters ?? {}), ownerId: userId } };
            }
            if (name === 'browser_request_manual_pick') {
              // Mismo principio que `credential` arriba — `requestedBy`
              // identifica quién pidió el link de un solo uso (queda
              // auditado en element_picks.requestedBy, ver
              // browser/element-picks.ts), nunca puede venir del modelo.
              finalArgs = { ...(finalArgs as Record<string, unknown>), requestedBy: userId };
            }
            // Gate de Preview 1 (auditoría 2026-09-19): crear o registrar un tag
            // con evento exige que en ESTE turno haya pasado una validación de
            // preview (`browser_preview_event_config` con `passed: true`). Antes
            // era sólo una instrucción del prompt, así que un modelo que la
            // ignoraba dejaba un tag con un selector/EventConfig sin validar.
            if (GATED_BY_PREVIEW_TOOL_NAMES.has(name) && argsMencionanEvento(args) && !previewOkEnTurno) {
              return denied(
                'Antes de crear o registrar un tag con evento tienes que correr browser_preview_event_config sobre el selector real y que devuelva passed: true (Preview 1).'
              );
            }

            // Si el turno ya se canceló, no se ejecuta ninguna herramienta
            // (importante para las mutantes: no se crea/registra nada después de
            // "Detener" ni de cerrar la pestaña — auditoría 2026-09-19).
            if (options?.abortSignal?.aborted) {
              return denied('La operación se canceló: no se ejecutó ninguna acción.');
            }

            // Recorte de resultados de herramienta (auditoría 2026-09-19): un
            // resultado gigante (p.ej. un listado enorme o un dataLayer completo)
            // viajaba entero al proveedor en cada paso, inflando costo y pudiendo
            // romper la ventana de contexto. El tope es generoso: sólo corta lo
            // patológico.
            const result = recortarResultadoDeHerramienta(await originalExecute(finalArgs as never, options));

            // Si la validación de preview pasó, se recuerda para el resto del turno.
            if (name === 'browser_preview_event_config' && extractPassedFlag(result) === true) {
              previewOkEnTurno = true;
            }

            if (
              name === 'gtm_find_entity_by_name' &&
              result &&
              typeof result === 'object' &&
              !('isError' in result && result.isError)
            ) {
              try {
                const text = (result as { content?: Array<{ type: string; text?: string }> }).content?.[0]?.text;
                const parsed = text ? JSON.parse(text) : null;
                if (parsed && parsed.exactMatch === null && Array.isArray(parsed.similarMatches)) {
                  for (const match of parsed.similarMatches) {
                    if (typeof match?.entityId === 'string') ambiguousEntityIds.add(match.entityId);
                  }
                }
              } catch {
                // Resultado no parseable como JSON (ej. ya viene isError con
                // texto libre) — no hay nada que trackear, seguir de largo.
              }
            }

            return result;
          }) as typeof originalExecute,
        },
      ];
    })
  );
}
