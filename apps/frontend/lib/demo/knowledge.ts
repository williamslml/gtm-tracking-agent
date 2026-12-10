/**
 * Rutas del sandbox para la base de conocimiento de eventos y parámetros.
 */
import type { KnowledgeEventProtectionLevel, ParameterType } from '../../hooks/use-knowledge';
import { state } from './store';
import { type DemoRequest, UNHANDLED } from './request';

/** Base de conocimiento de eventos y parámetros de la organización. */
export function handleKnowledge({ method, body, seg }: DemoRequest): unknown {
  // GET/POST/PUT/DELETE /organizations/active/knowledge/... — espejo de
  // gtm/knowledge.ts + knowledge-routes.ts: mismos topes (55 eventos, 32
  // parámetros — exactos al seed real, ver knowledge-seed.ts), mismo
  // chequeo de nombre duplicado case-insensitive, misma protección por
  // `protectionLevel` ('ecommerce' ni edita ni borra, 'standard' edita sin
  // borrar, 'custom' libre) y por parámetro usado por un evento 'ecommerce'
  // (ni renombra ni borra), misma relación muchos-a-muchos evento↔parámetro
  // armada en el momento (nunca pre-unida en el estado).
  if (seg[0] === 'organizations' && seg[1] === 'active' && seg[2] === 'knowledge') {
    const MAX_KNOWLEDGE_EVENTS = 55;
    const MAX_KNOWLEDGE_PARAMETERS = 32;

    const assertNoDuplicateKnowledgeName = (
      entries: Array<{ id: string; name: string }>,
      name: string,
      excludeId: string | undefined,
      label: string
    ): void => {
      const normalized = name.trim().toLowerCase();
      if (entries.some((entry) => entry.id !== excludeId && entry.name.trim().toLowerCase() === normalized)) {
        throw new Error(`Ya existe un ${label} llamado "${name.trim()}".`);
      }
    };

    // Protegido = obligatorio (isOptional: false) para al menos un evento
    // 'ecommerce' — nunca una lista de nombres fija, espejo exacto del
    // criterio real (isProtectedForEcommerce en gtm/knowledge.ts).
    const isProtectedForEcommerce = (parameterId: string): boolean =>
      state.knowledgeEventParameterLinks.some(
        (link) =>
          link.parameterId === parameterId &&
          !link.isOptional &&
          state.knowledgeEvents.find((event) => event.id === link.eventId)?.protectionLevel === 'ecommerce'
      );

    const buildKnowledgeResponse = () => ({
      events: state.knowledgeEvents.map((event) => ({
        ...event,
        parameters: state.knowledgeEventParameterLinks
          .filter((link) => link.eventId === event.id)
          .map((link) => {
            const parameter = state.knowledgeParameters.find((candidate) => candidate.id === link.parameterId);
            return parameter
              ? {
                  ...parameter,
                  protectedForEcommerce: isProtectedForEcommerce(parameter.id),
                  isOptional: link.isOptional,
                }
              : undefined;
          })
          .filter((parameter): parameter is NonNullable<typeof parameter> => parameter !== undefined),
      })),
      parameters: state.knowledgeParameters.map((parameter) => ({
        ...parameter,
        protectedForEcommerce: isProtectedForEcommerce(parameter.id),
      })),
    });

    const assertEventEditable = (event: { protectionLevel: KnowledgeEventProtectionLevel }): void => {
      if (event.protectionLevel === 'ecommerce') {
        throw new Error('Este evento es parte del estándar de ecommerce y no se puede editar.');
      }
    };
    const assertEventDeletable = (event: { protectionLevel: KnowledgeEventProtectionLevel }): void => {
      if (event.protectionLevel !== 'custom') {
        throw new Error('Este evento es parte del estándar de la organización y no se puede borrar.');
      }
    };

    // GET .../knowledge
    if (method === 'GET' && seg.length === 3) return buildKnowledgeResponse();

    // .../knowledge/events[/:id][/parameters[/:parameterId]]
    if (seg[3] === 'events') {
      if (seg.length === 4 && method === 'POST') {
        const name = String(body?.name ?? '').trim();
        const description = String(body?.description ?? '').trim();
        if (!name || !description) throw new Error('Nombre y descripción son obligatorios');
        if (description.length > 50) throw new Error('La descripción no puede superar los 50 caracteres');
        assertNoDuplicateKnowledgeName(state.knowledgeEvents, name, undefined, 'evento');
        if (state.knowledgeEvents.length >= MAX_KNOWLEDGE_EVENTS) {
          throw new Error(`Ya se llegó al máximo de ${MAX_KNOWLEDGE_EVENTS} eventos para esta organización`);
        }
        const created = {
          id: `knowledge-event-demo-${Date.now()}`,
          name,
          description,
          protectionLevel: 'custom' as const,
        };
        state.knowledgeEvents.push(created);
        return created;
      }

      const eventId = seg[4] ? decodeURIComponent(seg[4]) : null;
      if (eventId && seg.length === 5) {
        const event = state.knowledgeEvents.find((candidate) => candidate.id === eventId);
        if (!event) throw new Error(`Evento de Knowledge desconocido: "${eventId}"`);
        if (method === 'PUT') {
          assertEventEditable(event);
          const name = String(body?.name ?? '').trim();
          const description = String(body?.description ?? '').trim();
          if (!name || !description) throw new Error('Nombre y descripción son obligatorios');
          if (description.length > 50) throw new Error('La descripción no puede superar los 50 caracteres');
          assertNoDuplicateKnowledgeName(state.knowledgeEvents, name, eventId, 'evento');
          event.name = name;
          event.description = description;
          return event;
        }
        if (method === 'DELETE') {
          assertEventDeletable(event);
          state.knowledgeEvents = state.knowledgeEvents.filter((candidate) => candidate.id !== eventId);
          state.knowledgeEventParameterLinks = state.knowledgeEventParameterLinks.filter(
            (link) => link.eventId !== eventId
          );
          return { deleted: true };
        }
      }

      if (eventId && seg[5] === 'parameters') {
        const event = state.knowledgeEvents.find((candidate) => candidate.id === eventId);
        if (!event) throw new Error(`Evento de Knowledge desconocido: "${eventId}"`);
        if (seg.length === 6 && method === 'POST') {
          assertEventEditable(event);
          const parameterId = String(body?.parameterId ?? '');
          if (!state.knowledgeParameters.some((candidate) => candidate.id === parameterId)) {
            throw new Error(`Parámetro de Knowledge desconocido: "${parameterId}"`);
          }
          if (
            !state.knowledgeEventParameterLinks.some(
              (link) => link.eventId === eventId && link.parameterId === parameterId
            )
          ) {
            state.knowledgeEventParameterLinks.push({ eventId, parameterId, isOptional: body?.isOptional === true });
          }
          return { linked: true };
        }
        const parameterId = seg[6] ? decodeURIComponent(seg[6]) : null;
        if (parameterId && seg.length === 7 && method === 'PUT') {
          // Espejo de setEventParameterOptional (gtm/knowledge.ts) — cambia
          // isOptional de la asociación ya existente, sin desasociar/reasociar.
          assertEventEditable(event);
          const link = state.knowledgeEventParameterLinks.find(
            (candidate) => candidate.eventId === eventId && candidate.parameterId === parameterId
          );
          if (!link) throw new Error(`El parámetro "${parameterId}" no está asociado a este evento`);
          link.isOptional = body?.isOptional === true;
          return { isOptional: link.isOptional };
        }
        if (parameterId && seg.length === 7 && method === 'DELETE') {
          assertEventEditable(event);
          state.knowledgeEventParameterLinks = state.knowledgeEventParameterLinks.filter(
            (link) => !(link.eventId === eventId && link.parameterId === parameterId)
          );
          return { linked: false };
        }
      }
    }

    // .../knowledge/parameters[/:id]
    if (seg[3] === 'parameters') {
      const KNOWLEDGE_PARAMETER_TYPES: ParameterType[] = ['text', 'number', 'currency', 'date', 'product_list'];
      const readType = (): ParameterType | null => {
        const type = body?.type;
        if (type === null || type === undefined) return null;
        if (!KNOWLEDGE_PARAMETER_TYPES.includes(type as ParameterType)) {
          throw new Error(`"type" inválido: "${String(type)}"`);
        }
        return type as ParameterType;
      };

      if (seg.length === 4 && method === 'POST') {
        const name = String(body?.name ?? '').trim();
        const description = String(body?.description ?? '').trim();
        if (!name || !description) throw new Error('Nombre y descripción son obligatorios');
        if (description.length > 50) throw new Error('La descripción no puede superar los 50 caracteres');
        assertNoDuplicateKnowledgeName(state.knowledgeParameters, name, undefined, 'parámetro');
        if (state.knowledgeParameters.length >= MAX_KNOWLEDGE_PARAMETERS) {
          throw new Error(`Ya se llegó al máximo de ${MAX_KNOWLEDGE_PARAMETERS} parámetros para esta organización`);
        }
        const created = { id: `knowledge-parameter-demo-${Date.now()}`, name, description, type: readType() };
        state.knowledgeParameters.push(created);
        return { ...created, protectedForEcommerce: false };
      }

      const parameterId = seg[4] ? decodeURIComponent(seg[4]) : null;
      if (parameterId && seg.length === 5) {
        const parameter = state.knowledgeParameters.find((candidate) => candidate.id === parameterId);
        if (!parameter) throw new Error(`Parámetro de Knowledge desconocido: "${parameterId}"`);
        if (method === 'PUT') {
          // Protegido = solo lectura COMPLETO (nombre, descripción y tipo),
          // no solo el nombre — mismo criterio que updateKnowledgeParameter
          // en gtm/knowledge.ts.
          if (isProtectedForEcommerce(parameterId)) {
            throw new Error('Este parámetro es obligatorio para un evento estándar de ecommerce y no se puede editar.');
          }
          const name = String(body?.name ?? '').trim();
          const description = String(body?.description ?? '').trim();
          if (!name || !description) throw new Error('Nombre y descripción son obligatorios');
          if (description.length > 50) throw new Error('La descripción no puede superar los 50 caracteres');
          assertNoDuplicateKnowledgeName(state.knowledgeParameters, name, parameterId, 'parámetro');
          parameter.name = name;
          parameter.description = description;
          parameter.type = readType();
          return { ...parameter, protectedForEcommerce: isProtectedForEcommerce(parameterId) };
        }
        if (method === 'DELETE') {
          if (isProtectedForEcommerce(parameterId)) {
            throw new Error('Este parámetro es obligatorio para un evento estándar de ecommerce y no se puede borrar.');
          }
          state.knowledgeParameters = state.knowledgeParameters.filter((candidate) => candidate.id !== parameterId);
          state.knowledgeEventParameterLinks = state.knowledgeEventParameterLinks.filter(
            (link) => link.parameterId !== parameterId
          );
          return { deleted: true };
        }
      }
    }
  }
  return UNHANDLED;
}
