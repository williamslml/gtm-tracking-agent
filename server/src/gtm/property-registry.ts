/**
 * Propiedades (contenedores de GTM) registradas. Los datos que la persona puede leer y
 * corregir viven en sus notas; los identificadores de trabajo, en el estado local.
 */
import { AppError } from '../lib/errors.js';
import { assertRetaggable, retagClientNotes } from './client-notes.js';
import { rememberAccount } from '../store/client-accounts.js';
import {
  propertyState,
  readState,
  updateState,
  updatePropertyState,
  type LocalState,
  type SdkCheck,
} from '../store/state.js';
import {
  assertAlias,
  copyPropertyNote,
  deletePropertyNote,
  findPropertyNote,
  listPropertyNotes,
  savePropertyNote,
  type PropertyNote,
} from '../store/properties.js';
import { inertText } from '../store/markdown.js';
import { assertClientName } from '../store/notes.js';
import { saveReceivesFrom } from './container-roles.js';
import type { GtmPropertyRecord } from './gtm-client.js';
import { normalizeTaggingStyles } from './tagging-style.js';

function toRecord(note: PropertyNote, state = readState()): GtmPropertyRecord {
  const local = propertyState(note.alias, state);
  return {
    alias: note.alias,
    client: note.client,
    accountId: note.accountId,
    containerId: note.containerId,
    containerPublicId: note.containerPublicId,
    baseUrl: note.baseUrl,
    description: note.description,
    taggingStyles: note.taggingStyles,
    disconnected: note.disconnected,
    ga4PropertyId: note.ga4PropertyId,
    measurementId: note.measurementId,
    timezone: note.timezone,
    otherGa4: note.otherGa4.flatMap((item) => {
      const [propertyId = '', measurementId] = item.split(/\s+/);
      return /^\d+$/.test(propertyId) ? [{ propertyId, measurementId: measurementId ?? null }] : [];
    }),
    activeWorkspaceId: local.activeWorkspaceId,
    qaEnvironmentId: local.qaEnvironmentId,
    trackingSdkTagId: local.trackingSdkTagId,
  };
}

function noteOrThrow(alias: string): PropertyNote {
  const note = findPropertyNote(alias);
  if (!note)
    throw new AppError(
      'CONFIG_ERROR',
      `La propiedad "${alias}" no está registrada. Regístrala con /gtm-tracking:client-context.`
    );
  return note;
}

function patchNote(alias: string, patch: Partial<PropertyNote>): void {
  savePropertyNote({ ...noteOrThrow(alias), ...patch });
}

export async function listProperties(options: { includeDisconnected?: boolean } = {}): Promise<GtmPropertyRecord[]> {
  const state = readState();
  return listPropertyNotes()
    .filter((note) => options.includeDisconnected || !note.disconnected)
    .map((note) => toRecord(note, state));
}

export async function getProperty(alias: string): Promise<GtmPropertyRecord> {
  return toRecord(noteOrThrow(alias));
}

export async function findPropertyByGtmLocation(
  accountId: string,
  containerId: string
): Promise<GtmPropertyRecord | null> {
  const note = listPropertyNotes().find((item) => item.accountId === accountId && item.containerId === containerId);
  return note ? toRecord(note) : null;
}

/** Lanza si ese registro chocaría con lo que ya hay. No guarda nada. */
export async function assertCanRegister(input: {
  alias: string;
  client: string;
  accountId: string;
  containerId: string;
}) {
  const alias = assertAlias(input.alias);
  const client = assertClientName(input.client);
  const sameName = findPropertyNote(alias);
  if (sameName && (sameName.accountId !== input.accountId || sameName.containerId !== input.containerId)) {
    throw new AppError('VALIDATION_ERROR', `El nombre "${alias}" ya lo usa otra propiedad. Elige uno distinto.`);
  }
  const sameContainer = await findPropertyByGtmLocation(input.accountId, input.containerId);
  if (sameContainer && sameContainer.alias !== alias) {
    throw new AppError('VALIDATION_ERROR', `Ese contenedor ya está registrado como "${sameContainer.alias}".`);
  }
  if (sameName && sameName.client !== client) {
    throw new AppError('VALIDATION_ERROR', `"${alias}" ya está en las notas de ${sameName.client}.`);
  }
  return { alias, client, sameName };
}

export async function registerProperty(input: {
  alias: string;
  client: string;
  accountId: string;
  containerId: string;
  containerPublicId?: string | null;
  baseUrl?: string | null;
  description?: string | null;
}): Promise<GtmPropertyRecord> {
  const { alias, client, sameName } = await assertCanRegister(input);
  savePropertyNote({
    taggingStyles: ['sdk'],
    roles: [],
    scopeType: 'domain',
    scopeHost: null,
    scopeRoutes: [],
    receivesFrom: [],
    ga4PropertyId: null,
    measurementId: null,
    timezone: null,
    otherGa4: [],
    ...sameName,
    alias,
    client,
    accountId: input.accountId,
    containerId: input.containerId,
    containerPublicId: input.containerPublicId ?? sameName?.containerPublicId ?? null,
    baseUrl: input.baseUrl ?? sameName?.baseUrl ?? null,
    description: input.description ?? sameName?.description ?? null,
    disconnected: false,
  });
  if (readState().managedEntities.some((entity) => entity.propertyAlias === containerKey(input.containerId)))
    updateState((state) => restoreManaged(state, alias, input.containerId));
  return getProperty(alias);
}

export async function updateProperty(
  alias: string,
  patch: { baseUrl?: string; description?: string; taggingStyles?: readonly string[] }
): Promise<GtmPropertyRecord> {
  const taggingStyles = patch.taggingStyles && normalizeTaggingStyles(patch.taggingStyles);
  patchNote(alias, {
    ...(patch.baseUrl !== undefined ? { baseUrl: patch.baseUrl } : {}),
    ...(patch.description !== undefined ? { description: patch.description } : {}),
    ...(taggingStyles ? { taggingStyles } : {}),
  });
  return getProperty(alias);
}

export async function setPropertyDisconnected(alias: string, disconnected: boolean): Promise<GtmPropertyRecord> {
  patchNote(alias, { disconnected });
  return getProperty(alias);
}

/** Cambia el nombre en las notas y en el estado local. El contenedor no se toca. */
export async function renameProperty(oldAlias: string, requested: string): Promise<GtmPropertyRecord> {
  const newAlias = assertAlias(requested);
  const note = noteOrThrow(oldAlias);
  if (newAlias === oldAlias) return getProperty(oldAlias);
  if (findPropertyNote(newAlias))
    throw new AppError('VALIDATION_ERROR', `Ya existe una propiedad llamada "${newAlias}". Elige otro nombre.`);
  // Con la propiedad ya copiada, una nota que no se puede reescribir dejaría dos.
  assertRetaggable(note.client);

  const renamed = (alias: string) => (alias === oldAlias ? newAlias : alias);
  // Primero la copia nueva: si algo se corta, quedan las dos y no se pierde ninguna.
  copyPropertyNote(note, newAlias);
  updateState((state) => {
    if (Object.hasOwn(state.properties, oldAlias)) {
      state.properties[newAlias] = state.properties[oldAlias]!;
      delete state.properties[oldAlias];
    }
    for (const list of [state.pendingItems, state.managedEntities, state.consents, state.rejections]) {
      for (const row of list) row.propertyAlias = renamed(row.propertyAlias);
    }
    for (const contract of state.contracts) {
      contract.emitterProperty = renamed(contract.emitterProperty);
      contract.receiverProperty = renamed(contract.receiverProperty);
    }
    for (const pair of state.tagPlacement.pairs) {
      pair.customHtmlProperty = renamed(pair.customHtmlProperty);
      pair.listenerProperty = renamed(pair.listenerProperty);
    }
    // La clave termina en `/<propiedad> · <evento>`.
    state.notedParameters = Object.fromEntries(
      Object.entries(state.notedParameters).map(([key, names]) => [
        key.startsWith(`${note.client}/`)
          ? key.replace(`/${inertText(oldAlias)} · `, () => `/${inertText(newAlias)} · `)
          : key,
        names,
      ])
    );
  });
  for (const other of listPropertyNotes()) {
    if (other.receivesFrom.includes(oldAlias) && other.alias !== oldAlias) {
      saveReceivesFrom(other, other.receivesFrom.map(renamed));
    }
  }
  retagClientNotes(note.client, oldAlias, newAlias);
  deletePropertyNote(note);
  return getProperty(newAlias);
}

/** Dueño provisional de lo que creó el plugin en un contenedor que se olvidó. */
const containerKey = (containerId: string) => `container:${containerId}`;

function restoreManaged(state: LocalState, alias: string, containerId: string): void {
  for (const entity of state.managedEntities)
    if (entity.propertyAlias === containerKey(containerId)) entity.propertyAlias = alias;
}

/** Quita lo que solo vale en ese contenedor. */
function forgetContainer(state: LocalState, alias: string, containerId: string): void {
  delete state.properties[alias];
  state.pendingItems = state.pendingItems.filter((item) => item.propertyAlias !== alias);
  for (const entity of state.managedEntities)
    if (entity.propertyAlias === alias) entity.propertyAlias = containerKey(containerId);
  state.consents = state.consents.filter((item) => item.propertyAlias !== alias);
  state.rejections = state.rejections.filter((item) => item.propertyAlias !== alias);
}

/**
 * Olvida la propiedad: quita sus notas y su estado local. El contenedor de GTM queda igual. Lo que creó
 * el plugin se sigue recordando por contenedor: si no, al registrarlo otra vez un tag sin QA pasaría
 * por ajeno y saldría activo.
 */
export async function forgetProperty(alias: string): Promise<void> {
  const note = noteOrThrow(alias);
  // Con una nota que no se puede reescribir, se olvidaría a medias.
  assertRetaggable(note.client);
  updateState((state) => {
    forgetContainer(state, alias, note.containerId);
    state.contracts = state.contracts.filter(
      (item) => item.emitterProperty !== alias && item.receiverProperty !== alias
    );
    state.tagPlacement.pairs = state.tagPlacement.pairs.filter(
      (pair) => pair.customHtmlProperty !== alias && pair.listenerProperty !== alias
    );
    if (state.tagPlacement.pairs.length === 0) state.tagPlacement.mode = 'independent';
  });
  for (const other of listPropertyNotes()) {
    if (other.alias !== alias && other.receivesFrom.includes(alias)) {
      saveReceivesFrom(
        other,
        other.receivesFrom.filter((item) => item !== alias)
      );
    }
  }
  retagClientNotes(note.client, alias, null);
  deletePropertyNote(note);
}

export async function setGa4Link(
  alias: string,
  link: { ga4PropertyId: string; measurementId: string | null; timezone: string } | null
): Promise<GtmPropertyRecord> {
  patchNote(alias, link ?? { ga4PropertyId: null, measurementId: null, timezone: null, otherGa4: [] });
  return getProperty(alias);
}

export async function setOtherGa4(
  alias: string,
  links: ReadonlyArray<{ propertyId: string; measurementId: string | null }>
): Promise<GtmPropertyRecord> {
  patchNote(alias, { otherGa4: links.map((link) => [link.propertyId, link.measurementId].filter(Boolean).join(' ')) });
  return getProperty(alias);
}

export async function setActiveWorkspace(alias: string, workspaceId: string): Promise<void> {
  updatePropertyState(alias, (property) => {
    property.activeWorkspaceId = workspaceId;
  });
}

export async function clearActiveWorkspaceIfMatches(alias: string, workspaceId: string): Promise<void> {
  updatePropertyState(alias, (property) => {
    if (property.activeWorkspaceId === workspaceId) property.activeWorkspaceId = null;
  });
}

export async function setTrackingSdkTagId(alias: string, tagId: string | null): Promise<void> {
  updatePropertyState(alias, (property) => {
    property.trackingSdkTagId = tagId;
  });
}

export async function setQaEnvironment(alias: string, environmentId: string): Promise<void> {
  updatePropertyState(alias, (property) => {
    property.qaEnvironmentId = environmentId;
  });
}

export function setSdkCheck(alias: string, check: SdkCheck): void {
  updatePropertyState(alias, (property) => {
    property.sdkCheck = check;
  });
}

/** La confirmación vale para esa cuenta de Google, esa cuenta de GTM y ese contenedor. */
export function isWriteConfirmed(property: GtmPropertyRecord, email: string): boolean {
  const confirmed = propertyState(property.alias).writeConfirmed;
  const noted = property.containerPublicId?.trim().toUpperCase();
  return (
    confirmed !== null &&
    confirmed.accountId === property.accountId &&
    confirmed.containerId === property.containerId &&
    (!confirmed.publicId || !noted || confirmed.publicId.toUpperCase() === noted) &&
    confirmed.email.toLowerCase() === email.toLowerCase()
  );
}

export function confirmWrites(property: GtmPropertyRecord, email: string): void {
  rememberAccount(property.client, email);
  const { rolesConfirmed, writeConfirmed: previous } = propertyState(property.alias);
  if (previous && previous.containerId !== property.containerId) {
    // La nota pasó a otro contenedor: los IDs de tags y del workspace anterior aquí serían de otra persona.
    updateState((state) => {
      forgetContainer(state, property.alias, previous.containerId);
      restoreManaged(state, property.alias, property.containerId);
    });
  }
  updatePropertyState(property.alias, (state) => {
    state.rolesConfirmed = rolesConfirmed;
    state.writeConfirmed = {
      accountId: property.accountId,
      containerId: property.containerId,
      publicId: property.containerPublicId?.trim() || null,
      email,
      at: new Date().toISOString(),
    };
  });
}
