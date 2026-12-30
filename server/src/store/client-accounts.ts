/**
 * Con qué cuenta de Google trabaja cada cliente en este equipo, para decir a cuál
 * cambiar. Va en `state.json`: las notas pueden ser compartidas y cada persona
 * entra con la suya. El plugin nunca cambia de cuenta solo.
 */
import type { GoogleSnapshot } from '../stape/store.js';
import { listPropertyNotes } from './properties.js';
import { propertyState, readState, updateState } from './state.js';

export function rememberAccount(client: string, email: string): void {
  if (readState().clientAccounts[client] === email) return;
  updateState((state) => void (state.clientAccounts[client] = email));
}

/** Anota los clientes cuyos contenedores aparecen en lo que ve la cuenta conectada. */
export function rememberReachable(gtm: GoogleSnapshot['gtm'], email: string): void {
  const reachable = new Set(
    gtm.flatMap((account) => account.containers.map((container) => `${account.accountId}/${container.containerId}`))
  );
  for (const note of listPropertyNotes()) {
    if (reachable.has(`${note.accountId}/${note.containerId}`)) rememberAccount(note.client, email);
  }
}

export function clientAccounts(): Array<{ client: string; googleAccount: string | null }> {
  const state = readState();
  const notes = listPropertyNotes();
  const clients = new Set([...notes.map((note) => note.client), ...Object.keys(state.clientAccounts)]);
  return [...clients]
    .sort((a, b) => a.localeCompare(b, 'es'))
    .map((client) => {
      // Lo confirmado antes de que se anotara la cuenta también dice con cuál se trabajaba.
      const confirmed = notes
        .filter((note) => note.client === client)
        .flatMap((note) => propertyState(note.alias, state).writeConfirmed ?? [])
        .sort((a, b) => b.at.localeCompare(a.at));
      return { client, googleAccount: state.clientAccounts[client] ?? confirmed[0]?.email ?? null };
    });
}
