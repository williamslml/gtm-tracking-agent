import { Hono } from 'hono';
import { secureHeaders } from 'hono/secure-headers';
import { requireMember, requireProof } from './auth/middleware.js';
import type { Env } from './env.js';
import { ServiceError } from './http.js';
import { accountRoutes } from './routes/accounts.js';
import { approvalRoutes } from './routes/approvals.js';
import { enrollmentRoutes } from './routes/enrollment.js';
import { invitationRoutes } from './routes/invitations.js';
import { locationRoutes } from './routes/location.js';
import { memberRoutes } from './routes/members.js';
import { privateChatRoutes } from './routes/private-chats.js';
import { qaKeyRoutes, qaPublicRoutes } from './routes/qa.js';
import { spaceMetaRoutes } from './routes/space-meta.js';
import { syncRoutes } from './routes/sync.js';
import { versionRoutes } from './routes/version.js';

// Sin CORS, salvo `/qa/*`: el resto solo lo llama el proceso principal de la aplicación de escritorio.
// `/qa/*` lo llama el SDK desde el sitio de un cliente (routes/qa.ts).
const app = new Hono<Env>();

const defaultHeaders = secureHeaders();
const qaHeaders = secureHeaders({ crossOriginResourcePolicy: 'cross-origin' });
app.use('*', (context, next) => (context.req.path.startsWith('/qa/') ? qaHeaders : defaultHeaders)(context, next));
app.use('*', async (context, next) => {
  await next();
  context.header('Cache-Control', 'no-store');
});

app.get('/health', (context) => context.json({ service: 'gtm-agent-space', status: 'ok' }));
app.get('/ready', async (context) => {
  try {
    await context.env.DB.prepare('SELECT 1').first();
    return context.json({ status: 'ready', database: 'available' });
  } catch {
    return context.json({ status: 'not_ready', database: 'unavailable' }, 503);
  }
});

app.route('/', spaceMetaRoutes);
// Públicas, sin sesión: la autorización es la firma Ed25519 del enlace de QA.
app.route('/', qaPublicRoutes);

app.use('/v1/*', requireProof);
app.use('/v1/*', requireMember);

app.route('/', enrollmentRoutes);
app.route('/', accountRoutes);
app.route('/', memberRoutes);
app.route('/', invitationRoutes);
app.route('/', syncRoutes);
app.route('/', approvalRoutes);
app.route('/', privateChatRoutes);
app.route('/', versionRoutes);
app.route('/', locationRoutes);
app.route('/', qaKeyRoutes);

app.notFound((context) => context.json({ error: 'not_found' }, 404));
app.onError((error, context) => {
  if (error instanceof ServiceError) {
    if (error.extra.retryAfterSeconds) context.header('Retry-After', String(error.extra.retryAfterSeconds));
    return context.json({ ...error.extra, error: error.code }, error.status);
  }
  // Nunca registrar cuerpos, pruebas, tokens de invitación ni secretos.
  console.error('Unhandled space-service error', error.name);
  return context.json({ error: 'internal_error' }, 500);
});

export default app;
