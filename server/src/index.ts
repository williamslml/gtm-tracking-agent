import { nodeProblem } from './lib/node-version.js';

const problem = nodeProblem(process.versions.node);
if (problem) {
  process.stderr.write(`${problem}\n`);
  process.exit(1);
}

// Después de mirar la versión: con un Node antiguo, lo demás podría fallar al cargarse y sin explicación.
const [{ startServer }, { log }] = await Promise.all([import('./mcp/server.js'), import('./mcp/tool.js')]);

startServer().catch((error: unknown) => {
  log.fatal({ err: error }, 'no se pudo iniciar el servidor');
  process.exit(1);
});
