/** Cada pedido que crea o cambia eventos queda en `<Cliente>/work/<fecha_descripción>/`. */
import { mkdirSync } from 'node:fs';
import { listProperties } from '../gtm/client.js';
import { AppError } from '../lib/errors.js';
import { cleanForReport } from '../lib/redact.js';
import { QA_STATUS_TEXT } from '../qa/status-text.js';
import { cleanRoute } from '../catalog/wording.js';
import { writeTextAtomic } from '../store/atomic-file.js';
import { inertText } from '../store/markdown.js';
import { localDay } from '../store/today.js';
import { assertClientName, clientPath, listRequirementIds, requirementNotePath, updateNote } from '../store/notes.js';
import { aliasesOf, itemsOf } from './hooks.js';
import {
  headingOf,
  PUBLISHED,
  readEvents,
  readRequest,
  readRequirement,
  shown,
  writeRequest,
  type EventSection,
  type Request,
  type RequirementStatus,
} from './note.js';

export { onPublished, onQaApproved, type RequirementUpdate } from './hooks.js';

const MIN_WORDS = 3;
const MAX_WORDS = 5;

export interface OpenRequirement {
  client: string;
  /** De tres a cinco palabras. */
  description: string;
  ticket?: string;
  requestedBy?: string;
  routes?: string[];
  /** Para retomar uno: se usa su misma carpeta. */
  requirementId?: string;
}

const oneLine = (text: string) => inertText(cleanForReport(text).replace(/\s+/g, ' '));
const cleanRoutes = (routes: readonly string[] = []) =>
  routes.map((route) => cleanRoute(oneLine(route))).filter(Boolean);

async function assertKnownClient(client: string): Promise<string> {
  const name = assertClientName(client);
  if (!(await listProperties()).some((property) => property.client === name)) {
    throw new AppError('VALIDATION_ERROR', `No hay propiedades registradas del cliente "${name}".`);
  }
  return name;
}

function existing(client: string, id: string) {
  const found = readRequirement(client, id);
  if (!found)
    throw new AppError('VALIDATION_ERROR', `No existe el requerimiento "${id}". Búscalo con gtm_get_requirement.`);
  return found;
}

/** Crea la carpeta, con `-2`, `-3`… si ese nombre ya existe. */
function claimFolder(client: string, base: string): { id: string; folder: string } {
  mkdirSync(clientPath(client, 'work'), { recursive: true });
  for (let i = 1; ; i++) {
    const id = i === 1 ? base : `${base}-${i}`;
    const folder = clientPath(client, 'work', id);
    try {
      mkdirSync(folder);
      return { id, folder };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
  }
}

export async function gtm_open_requirement(input: OpenRequirement): Promise<{ requirementId: string; folder: string }> {
  const client = await assertKnownClient(input.client);
  const routes = cleanRoutes(input.routes);
  const requestedBy = oneLine(input.requestedBy ?? '');

  if (input.requirementId) {
    const { file, folder, text } = existing(client, input.requirementId);
    if (readRequest(text).status === PUBLISHED) {
      throw new AppError(
        'VALIDATION_ERROR',
        'Ese requerimiento ya se publicó y no cambia. Abre uno nuevo para este pedido.'
      );
    }
    updateNote(file, text, (current) => {
      const request = readRequest(current);
      return writeRequest(current, {
        ...request,
        requestedBy: request.requestedBy || requestedBy,
        routes: [...new Set([...request.routes, ...routes])],
      });
    });
    return { requirementId: input.requirementId, folder };
  }

  const title = oneLine(input.description).replace(/^#+\s*/, '');
  const words = title
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  if (words.length < MIN_WORDS || words.length > MAX_WORDS) {
    throw new AppError('VALIDATION_ERROR', `Describe el pedido con ${MIN_WORDS} a ${MAX_WORDS} palabras.`);
  }
  const ticket = (input.ticket ?? '')
    .trim()
    .replace(/[^A-Za-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 30);
  const date = localDay();
  const { id, folder } = claimFolder(
    client,
    [date, ticket, words.join('-').slice(0, 60).replace(/-+$/, '')].filter(Boolean).join('_')
  );
  const request: Request = { title, date, ticket, requestedBy, routes: [...new Set(routes)], status: 'Abierto' };
  writeTextAtomic(
    requirementNotePath(client, id),
    writeRequest(`# ${title.charAt(0).toUpperCase()}${title.slice(1)}\n`, request)
  );
  return { requirementId: id, folder };
}

export interface RequirementView {
  requirements?: Array<{ requirementId: string; title: string; date: string; status: string }>;
  requirementId?: string;
  folder?: string;
  file?: string;
  title?: string;
  date?: string;
  ticket?: string;
  requestedBy?: string;
  routes?: string[];
  status?: RequirementStatus;
  events?: Array<{
    propertyAlias: string;
    event: string;
    status: string;
    moment: string;
    endpoint: string;
    platform: string;
    previousVersion: string;
    publishedVersion: string;
  }>;
  created?: string[];
  changed?: string[];
  revert?: string[];
}

const changesOf = (events: readonly EventSection[], verb: string) => [
  ...new Set(
    events.flatMap((event) =>
      event.changes
        .filter((change) => change.startsWith(`${verb} `))
        .map((change) => `${event.propertyAlias}: ${shown(change.slice(verb.length + 1))}`)
    )
  ),
];

/** Cómo deshacerlo, por propiedad. */
function revertOf(events: readonly EventSection[]): string[] {
  return [...new Set(events.map((event) => event.propertyAlias))].flatMap((alias) => {
    const own = events.filter((event) => event.propertyAlias === alias);
    const names = (verb: string) => changesOf(own, verb).map((item) => item.slice(alias.length + 2));
    const [created, changed] = [names('creó'), names('cambió')];
    const previous = shown(own.map((event) => event.previousVersion).find((version) => /^\d+$/.test(version)) ?? '');
    const isLive = own.some((event) => event.status === PUBLISHED);
    return [
      ...(created.length > 0
        ? [`${alias}: borra con gtm_delete_elements (o pausa con gtm_pause_tag) lo que creó: ${created.join(', ')}.`]
        : []),
      ...(changed.length > 0
        ? [`${alias}: devuelve ${changed.join(', ')} a como estaba${previous ? ` en la versión ${previous}` : ''}.`]
        : []),
      ...(isLive && previous
        ? [
            `${alias}: o vuelve a la versión ${previous} con gtm_publish_version; deshace también todo lo que se publicó después.`,
          ]
        : []),
      isLive
        ? `${alias}: publica el cambio para que llegue al sitio.`
        : `${alias}: todavía no está publicado; con deshacer el borrador basta.`,
    ];
  });
}

/** En un requerimiento, lo aprobado lleva el estado que se anota en su nota. */
const PENDING_STATUS = { ...QA_STATUS_TEXT, approved: 'Probado' };

export async function gtm_get_requirement(client: string, requirementId?: string): Promise<RequirementView> {
  const name = await assertKnownClient(client);
  if (!requirementId) {
    return {
      requirements: listRequirementIds(name).flatMap((id) => {
        const found = readRequirement(name, id);
        if (!found) return [];
        const { title, date, status } = readRequest(found.text);
        return [{ requirementId: id, title: shown(title), date: shown(date), status: shown(status) }];
      }),
    };
  }
  const { file, folder, text } = existing(name, requirementId);
  const request = readRequest(text);
  const written = new Set<string>();
  // La nota es compartida: lo que sale de ella, también el alias, se filtra antes de usarlo.
  const sections = readEvents(text).map((section) => {
    written.add(headingOf(section.propertyAlias, section.event));
    return { ...section, propertyAlias: shown(section.propertyAlias) };
  });
  const events = sections.map((section) => ({
    propertyAlias: section.propertyAlias,
    event: shown(section.event),
    status: shown(section.status),
    moment: shown(section.moment.join('. ')),
    endpoint: shown(section.endpoint.join(', ')),
    platform: shown(section.platform.join(' · ')),
    previousVersion: shown(section.previousVersion),
    publishedVersion: shown(section.publishedVersion),
  }));
  // Lo que todavía no está en la nota porque no pasó la prueba.
  for (const item of itemsOf(requirementId, aliasesOf(name))) {
    if (item.entityType !== 'tag') continue;
    // En nativo `expectedEvent` va vacío: el nombre está en lo que se espera en la plataforma.
    const sent = (item.qaSpec?.platformExpectations ?? []).flatMap((expected) => expected.event ?? []);
    const event = item.qaSpec?.expectedEvent || sent[0] || item.entityName;
    const heading = headingOf(item.propertyAlias, event);
    const names = item.qaStatus === 'approved' ? [event, ...sent] : [event];
    if (names.some((name) => written.has(headingOf(item.propertyAlias, name)))) continue;
    written.add(heading);
    events.push({
      propertyAlias: item.propertyAlias,
      event,
      status: PENDING_STATUS[item.qaStatus],
      moment: '',
      endpoint: '',
      platform: '',
      previousVersion: '',
      publishedVersion: '',
    });
  }
  return {
    requirementId,
    folder,
    file,
    title: shown(request.title),
    date: shown(request.date),
    ticket: shown(request.ticket),
    requestedBy: shown(request.requestedBy),
    routes: request.routes.map(shown),
    status: shown(request.status) as RequirementStatus,
    events,
    created: changesOf(sections, 'creó'),
    changed: changesOf(sections, 'cambió'),
    revert: revertOf(sections),
  };
}
