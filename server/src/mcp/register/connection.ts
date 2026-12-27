import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync } from 'node:fs';
import { cp } from 'node:fs/promises';
import { dirname, join, extname } from 'node:path';
import { z } from 'zod';
import { diagnose } from '../../diagnosis/service.js';
import { dataPath } from '../../lib/data-dir.js';
import { AppError } from '../../lib/errors.js';
import { sameAccount } from '../../stape/account.js';
import { connections } from '../../stape/connection.js';
import { googleSync } from '../../stape/sync.js';
import { findDriveFolders, NOTES_FOLDER_NAME, notesRoot, setNotesFolder } from '../../store/notes.js';
import { readState } from '../../store/state.js';
import { askToOpen, canOpenUrl } from '../ask.js';
import type { Registrar, ToolContext } from '../tool.js';

const service = z.enum(['gtm', 'ga4']).describe("'gtm' para Tag Manager, 'ga4' para Analytics.");
const LABEL = { gtm: 'Tag Manager', ga4: 'Analytics' } as const;

async function connectionReport() {
  const { gtm, ga4 } = await connections.status();
  const different = gtm.email && ga4.email && !sameAccount(gtm.email, ga4.email);
  return { gtm, ga4, warning: different ? `Tag Manager usa ${gtm.email} y Analytics usa ${ga4.email}. Usa la misma cuenta de Google en los dos.` : null };
}

function waitFor<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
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
      nextStep: 'Muestra esta dirección a la persona para que la abra y autorice. Vale 10 minutos. Después consulta gtm_get_connection_status.',
    };
  }
  const accepted = await askToOpen(server, `Autoriza ${LABEL[name]} con tu cuenta de Google, mediante Stape.`, authorizationUrl, randomUUID(), signal);
  if (!accepted) {
    connections.cancel(name);
    throw new AppError('VALIDATION_ERROR', `No se conectó ${LABEL[name]}: la persona no abrió la autorización.`);
  }
  operation.progress?.(0, 1, 'Esperando la autorización en el navegador');
  try {
    await waitFor(completed, signal);
  } catch (error) {
    connections.cancel(name);
    throw error;
  }
  const { failed } = await googleSync.sync();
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
    description: 'Dice si Tag Manager y Analytics están conectados y con qué cuenta de Google.',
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
      await connections.disconnect(name);
      return {
        disconnected: name,
        nextStep: 'El acceso se borró de este equipo. Para quitar también el permiso, entra a myaccount.google.com/connections, elige Stape y quita el acceso.',
      };
    },
  });

  tool('gtm_list_accounts', {
    title: 'Ver cuentas y contenedores',
    description: 'Lista las cuentas y contenedores web de Tag Manager y las propiedades de GA4 a las que llega la conexión. Con refresh vuelve a leerlas de Google.',
    input: { refresh: z.boolean().optional() },
    access: 'read',
    run: async ({ refresh }) => {
      const saved = refresh ? null : await googleSync.snapshot();
      return saved ? { ...saved, failed: [] } : await googleSync.sync().then(({ snapshot, failed }) => ({ ...snapshot, failed }));
    },
  });

  tool('gtm_diagnose', {
    title: 'Diagnóstico',
    description: 'Revisa Node, el navegador, las carpetas, la conexión, el SDK y la versión del plugin, y dice qué hacer con cada problema.',
    input: {},
    access: 'read',
    run: diagnose,
  });

  tool('gtm_set_notes_folder', {
    title: 'Elegir la carpeta de notas',
    description:
      'Define dónde se guardan Knowledge, las propiedades y los informes, en archivos .md. Sin folder, propone opciones en Google Drive para computadoras: muéstralas y deja elegir a la persona. Con folder, la usa; si no existe, la persona confirma antes de crearla.',
    input: { folder: z.string().trim().min(3).max(400).optional().describe('Ruta completa de la carpeta.') },
    access: 'local',
    idempotent: true,
    run: async ({ folder }, { ask }) => {
      const current = readState().notesFolder;
      if (!folder) {
        const options = findDriveFolders().map((drive) => join(drive, NOTES_FOLDER_NAME));
        return {
          current,
          options: options.map((path) => ({ path, exists: existsSync(path) })),
          note: current ? null : 'Todavía no hay una carpeta elegida: las notas están en este equipo y se borran al desinstalar el plugin.',
        };
      }
      const previous = current ?? dataPath('notas');
      if (!existsSync(folder)) {
        if (!existsSync(dirname(folder))) throw new AppError('VALIDATION_ERROR', `No existe ${dirname(folder)}. Revisa la ruta.`);
        await ask({ message: `Se creará esta carpeta para tus notas:\n\n${folder}`, confirm: 'Crear la carpeta' });
        mkdirSync(folder);
      }
      const copy = !current && !hasNotes(folder) && hasNotes(previous);
      const root = setNotesFolder(folder);
      // `cpSync` de Node 25 no copia a rutas con tildes en Windows.
      if (copy) await cp(previous, root, { recursive: true, force: false, filter: (source) => !extname(source) || extname(source) === '.md' });
      return { folder: notesRoot(), copiedFrom: copy ? previous : null };
    },
  });
}
