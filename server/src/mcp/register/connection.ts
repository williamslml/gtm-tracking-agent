import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync } from 'node:fs';
import { cp } from 'node:fs/promises';
import { dirname, extname, isAbsolute, resolve } from 'node:path';
import { z } from 'zod';
import { diagnose } from '../../diagnosis/service.js';
import { dataPath } from '../../lib/data-dir.js';
import { AppError } from '../../lib/errors.js';
import { sameAccount } from '../../stape/account.js';
import { clientAccounts, rememberReachable } from '../../store/client-accounts.js';
import { connections } from '../../stape/connection.js';
import { googleSync } from '../../stape/sync.js';
import {
  assertOneNotesFolder,
  findNotesFolders,
  notesFolderPair,
  notesRoot,
  renamePreviousNotesFolder,
  setNotesFolder,
} from '../../store/notes.js';
import { readState } from '../../store/state.js';
import { dialogText } from '../../lib/dialog.js';
import { askToOpen, canOpenUrl } from '../ask.js';
import type { Registrar, ToolContext } from '../tool.js';

const service = z.enum(['gtm', 'ga4']).describe("'gtm' para Tag Manager, 'ga4' para Analytics.");
const LABEL = { gtm: 'Tag Manager', ga4: 'Analytics' } as const;

async function connectionReport() {
  const { gtm, ga4 } = await connections.status();
  const different = gtm.email && ga4.email && !sameAccount(gtm.email, ga4.email);
  return {
    gtm,
    ga4,
    warning: different
      ? `Tag Manager usa ${gtm.email} y Analytics usa ${ga4.email}. Usa la misma cuenta de Google en los dos.`
      : null,
    ...knownClients(gtm.state === 'connected' ? gtm.email : null),
  };
}

/** La conexión se informa aunque las notas no se puedan leer. */
function knownClients(connected: string | null) {
  try {
    const clients = clientAccounts().map((item) => ({
      ...item,
      isConnected: Boolean(connected && item.googleAccount && sameAccount(connected, item.googleAccount)),
    }));
    return { clients };
  } catch (error) {
    if (!(error instanceof AppError)) throw error;
    return { clients: [], clientsNotRead: error.message };
  }
}

async function syncAndRemember() {
  const result = await googleSync.sync();
  const { gtm } = await connections.status();
  if (gtm.state === 'connected' && gtm.email && !result.failed.some((item) => item.server === 'gtm')) {
    try {
      rememberReachable(result.snapshot.gtm, gtm.email);
    } catch (error) {
      // Sin notas no hay clientes que anotar.
      if (!(error instanceof AppError)) throw error;
    }
  }
  return result;
}

function waitFor<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    work.then(resolve, reject);
  });
}

async function connect(name: 'gtm' | 'ga4', { server, signal, operation }: ToolContext) {
  const { authorizationUrl, completed } = await connections.begin(name);
  if (!canOpenUrl(server)) {
    return {
      connected: false,
      authorizationUrl,
      nextStep:
        'Muestra esta dirección a la persona para que la abra y autorice. Vale 10 minutos. Después consulta gtm_get_connection_status.',
    };
  }
  try {
    const accepted = await askToOpen(
      server,
      `Autoriza ${LABEL[name]} con tu cuenta de Google, mediante Stape.`,
      authorizationUrl,
      randomUUID(),
      signal
    );
    if (!accepted) {
      throw new AppError(
        'VALIDATION_ERROR',
        `No se conectó ${LABEL[name]}: la persona no abrió la autorización. La conexión quedó como estaba.`
      );
    }
    operation.progress?.(0, 1, 'Esperando la autorización en el navegador');
    await waitFor(completed, signal);
  } catch (error) {
    // Sin esto, el receptor seguiría abierto y la conexión anterior, sin usar.
    await connections.cancel(name);
    throw error;
  }
  const { failed } = await syncAndRemember();
  return { connected: true, ...(await connectionReport()), failed };
}

const hasNotes = (folder: string) => existsSync(folder) && readdirSync(folder).length > 0;

export function registerConnectionTools(tool: Registrar): void {
  tool('gtm_connect', {
    title: 'Conectar con Google',
    description:
      'Conecta Tag Manager o Analytics mediante Stape. La persona autoriza en su navegador; espera a que termine. Conecta los dos con la misma cuenta de Google.',
    input: { service },
    access: 'local',
    idempotent: true,
    run: ({ service: name }, context) => connect(name, context),
  });

  tool('gtm_get_connection_status', {
    title: 'Ver la conexión',
    description:
      'Dice si Tag Manager y Analytics están conectados y con qué cuenta de Google. clients dice con qué cuenta se trabajó cada cliente en este equipo (googleAccount) y si es la conectada: si no ves un cliente, di a cuál cambiar con gtm_connect. El plugin no cambia de cuenta solo.',
    input: {},
    access: 'read',
    run: connectionReport,
  });

  tool('gtm_disconnect', {
    title: 'Desconectar de Google',
    description: 'Borra de este equipo el acceso a Tag Manager o Analytics. No cambia nada en Google.',
    input: { service },
    access: 'local',
    destructive: true,
    idempotent: true,
    run: async ({ service: name }) => {
      const account = (await connections.status())[name].email;
      await connections.disconnect(name);
      return {
        disconnected: name,
        account,
        ...(await connectionReport()),
        nextStep:
          'El acceso se borró de este equipo. Para quitar también el permiso, entra a myaccount.google.com/connections, elige Stape y quita el acceso.',
      };
    },
  });

  tool('gtm_list_accounts', {
    title: 'Ver cuentas y contenedores',
    description:
      'Lista las cuentas y contenedores web de Tag Manager y las propiedades de GA4 a las que llega la conexión. Con refresh vuelve a leerlas de Google.',
    input: { refresh: z.boolean().optional() },
    access: 'read',
    run: async ({ refresh }) => {
      const saved = refresh ? null : await googleSync.snapshot();
      return saved
        ? { ...saved, failed: [] }
        : await syncAndRemember().then(({ snapshot, failed }) => ({ ...snapshot, failed }));
    },
  });

  tool('gtm_diagnose', {
    title: 'Diagnóstico',
    description:
      'Revisa Node, el navegador, las carpetas, la conexión, el SDK y la versión del plugin, y dice qué hacer con cada problema.',
    input: {},
    access: 'read',
    run: diagnose,
  });

  tool('gtm_set_notes_folder', {
    title: 'Elegir la carpeta de notas',
    description:
      'Define la carpeta general de notas, workspace-gtm-tracking, con una carpeta por cliente y archivos .md. Sin folder, la busca en Google Drive para computadoras, también en unidades compartidas: found son las que ya hay, previous las que tienen el nombre anterior y options dónde se puede crear. Con folder, la usa y la crea si no existe. Para renombrar una con el nombre anterior, pasa la misma ubicación con el nombre nuevo: la persona lo confirma en un diálogo.',
    input: { folder: z.string().trim().min(3).max(400).optional().describe('Ruta completa de la carpeta.') },
    access: 'local',
    idempotent: true,
    run: async ({ folder }, { ask }) => {
      const current = readState().notesFolder;
      if (!folder) {
        return {
          current,
          ...findNotesFolders(),
          note: current
            ? null
            : 'Todavía no hay una carpeta elegida: las notas están en este equipo y se borran al desinstalar el plugin.',
        };
      }
      if (!isAbsolute(folder)) throw new AppError('VALIDATION_ERROR', 'Indica la ruta completa de la carpeta.');
      const target = resolve(folder);
      assertOneNotesFolder(target);
      const pair = notesFolderPair(target);
      if (
        pair &&
        target.toLowerCase() === pair.current.toLowerCase() &&
        !existsSync(target) &&
        existsSync(pair.previous)
      ) {
        await ask({
          message: [
            '¿Cambiar el nombre de la carpeta de notas?',
            `Ahora: ${dialogText(pair.previous, 300)}\nDespués: ${dialogText(target, 300)}`,
            'El contenido no cambia. Si la carpeta es compartida, el nombre cambia para todos: los otros equipos tienen que actualizar el plugin para encontrarla.',
          ].join('\n\n'),
          confirm: 'Cambiar el nombre de la carpeta',
        });
        renamePreviousNotesFolder(pair.previous, target);
      }
      const previous = current ?? dataPath('notas');
      if (!existsSync(folder)) {
        if (!existsSync(dirname(folder)))
          throw new AppError('VALIDATION_ERROR', `No existe ${dirname(folder)}. Revisa la ruta.`);
        mkdirSync(folder);
      }
      const copy = !current && !hasNotes(folder) && hasNotes(previous);
      const root = setNotesFolder(folder);
      // `cpSync` de Node 25 no copia a rutas con tildes en Windows.
      if (copy)
        await cp(previous, root, {
          recursive: true,
          force: false,
          filter: (source) => !extname(source) || extname(source) === '.md',
        });
      return { folder: notesRoot(), copiedFrom: copy ? previous : null };
    },
  });
}
