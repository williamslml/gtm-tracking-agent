import { startServer } from './mcp/server.js';
import { log } from './mcp/tool.js';

startServer().catch((error: unknown) => {
  log.fatal({ err: error }, 'no se pudo iniciar el servidor');
  process.exit(1);
});
