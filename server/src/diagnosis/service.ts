/** Revisión general del plugin: cada punto dice si está bien y, si no, qué hacer. */
import { accessSync, constants, mkdirSync } from 'node:fs';
import { basename } from 'node:path';
import { closeBrowser, defaultLauncher, openBrowser, pendingBrowsers } from '../browser/sessions.js';
import { PLUGIN_VERSION } from '../config/app.js';
import { requirePublishedSdk, sdkRelease } from '../config/sdk-release.js';
import { listProperties } from '../gtm/client.js';
import { dataDir } from '../lib/data-dir.js';
import { AppError } from '../lib/errors.js';
import { sameAccount } from '../stape/account.js';
import { connections } from '../stape/connection.js';
import {
  findConflictCopies,
  ignoredClientFolders,
  NOTES_FOLDER_NAME,
  notesRoot,
  PREVIOUS_NOTES_FOLDER_NAME,
} from '../store/notes.js';
import { readState } from '../store/state.js';

const MIN_NODE = 22;

interface Check {
  name: string;
  ok: boolean;
  detail: string;
}

const CONNECTION = {
  connected: 'Conectado',
  disconnected: 'Sin conectar. Usa gtm_connect.',
  reconnect: 'El acceso venció. Vuelve a conectar con gtm_connect.',
} as const;

async function check(name: string, run: () => Promise<string> | string): Promise<Check> {
  try {
    return { name, ok: true, detail: await run() };
  } catch (error) {
    return { name, ok: false, detail: error instanceof AppError ? error.message : 'No se pudo comprobar.' };
  }
}

const fail = (message: string): never => {
  throw new AppError('CONFIG_ERROR', message);
};

const FOLDER_PROBLEMS: Record<string, string> = {
  EACCES: 'este usuario no tiene permiso para escribir en ella. Dale permiso de escritura',
  EPERM: 'este usuario no tiene permiso para escribir en ella. Dale permiso de escritura',
  EROFS: 'está en un disco de solo lectura. Elige otra carpeta',
  EEXIST: 'hay un archivo con ese nombre. Cámbiale el nombre a ese archivo',
  ENOTDIR: 'una parte de esa ruta es un archivo. Elige otra carpeta',
  ENOENT: 'esa ubicación no existe. Elige otra carpeta',
  ENOSPC: 'el disco está lleno. Libera espacio',
};

function checkDataFolder(): string {
  const folder = dataDir();
  try {
    mkdirSync(folder, { recursive: true });
    accessSync(folder, constants.W_OK);
  } catch (error) {
    const problem =
      FOLDER_PROBLEMS[(error as NodeJS.ErrnoException).code ?? ''] ??
      'el sistema no dejó abrirla. Comprueba que exista y que puedas escribir en ella';
    fail(`No se puede usar la carpeta de datos ${folder}: ${problem} y reinicia Claude Code.`);
  }
  return folder;
}

export async function diagnose(): Promise<{ pluginVersion: string; ok: boolean; checks: Check[] }> {
  const checks = await Promise.all([
    check('Node', () =>
      Number(process.versions.node.split('.')[0]) >= MIN_NODE
        ? process.versions.node
        : fail(`Tienes Node ${process.versions.node}. Instala la versión ${MIN_NODE} o una posterior.`)
    ),
    check('Navegador', async () => {
      const browser = await openBrowser(defaultLauncher);
      try {
        return `Disponible (${browser.version()})`;
      } finally {
        pendingBrowsers.delete(browser);
        await closeBrowser(browser);
      }
    }),
    check('Carpeta de datos', checkDataFolder),
    check('Pendientes y resultados', () => `${readState().pendingItems.length} guardados`),
    check('Notas', async () => {
      const root = notesRoot();
      const properties = await listProperties();
      if (!readState().notesFolder)
        fail(
          'Todavía no elegiste una carpeta. Las notas están en este equipo y se borran al desinstalar el plugin. Usa gtm_set_notes_folder.'
        );
      const isPrevious = basename(root).toLowerCase() === PREVIOUS_NOTES_FOLDER_NAME.toLowerCase();
      return `${root} (${properties.length} propiedades)${isPrevious ? `. Tiene el nombre anterior: /gtm-tracking:setup puede renombrarla a ${NOTES_FOLDER_NAME}` : ''}`;
    }),
    check('Copias en conflicto', () => {
      const copies = findConflictCopies();
      return copies.length === 0
        ? 'No hay'
        : fail(
            `Google Drive dejó copias en conflicto: ${copies.join(', ')}. Pasa a cada nota lo que valga de su copia y borra la copia.`
          );
    }),
    check('Carpetas de clientes', () => {
      const ignored = ignoredClientFolders();
      return ignored.length === 0
        ? 'Todas se leen'
        : fail(
            `No se leen estas carpetas porque su nombre no puede ser el de un cliente: ${ignored.join(', ')}. Cámbiales el nombre o sácalas de ahí.`
          );
    }),
    ...(['gtm', 'ga4'] as const).map((service) =>
      check(service === 'gtm' ? 'Tag Manager' : 'Analytics', async () => {
        const { state, email } = (await connections.status())[service];
        return state === 'connected' ? `Conectado con ${email}` : fail(CONNECTION[state]);
      })
    ),
    check('Misma cuenta de Google', async () => {
      const { gtm, ga4 } = await connections.status();
      if (!gtm.email || !ga4.email) return 'Se revisa al conectar los dos servicios';
      return sameAccount(gtm.email, ga4.email)
        ? gtm.email
        : fail(`Tag Manager usa ${gtm.email} y Analytics usa ${ga4.email}. Conecta los dos con la misma.`);
    }),
    check('SDK de tracking', async () => {
      if (!sdkRelease().commit) fail('El SDK todavía no está publicado. Mientras tanto usa tags nativos.');
      return `${(await requirePublishedSdk()).version}, disponible en jsDelivr`;
    }),
  ]);
  return { pluginVersion: PLUGIN_VERSION, ok: checks.every((item) => item.ok), checks };
}
