import { createHmac } from 'node:crypto';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import fastifyStatic from '@fastify/static';
import Fastify, { LogController } from 'fastify';
import { ZodError, z } from 'zod';
import { createAuth } from './auth.ts';
import type { Config } from './config.ts';
import { NotAllowed, NotFound, TooMany, type Conversations } from './conversations.ts';
import type { Db } from './db.ts';
import { chatRoutes } from './routes/chat.ts';
import { evalRoutes } from './routes/eval.ts';
import { opsRoutes } from './routes/ops.ts';
import type { Sync } from './sync.ts';
import { TmsRejected, TmsUnavailable } from './tms/client.ts';

export const webhookPath = (config: Config) => `/webhooks/tms/${createHmac('sha256', config.sessionSecret).update('tms-webhook').digest('hex').slice(0, 32)}`;

export function buildApp(deps: { config: Config; db: Db; conversations: Conversations; sync: Sync; logger?: boolean }) {
  const { config, db, conversations, sync } = deps;
  // Request logging is off: URLs hold chat tokens and bodies hold customer messages.
  const app = Fastify({ logger: deps.logger ? { level: 'info' } : false, logController: new LogController({ disableRequestLogging: true }), bodyLimit: 64 * 1024, trustProxy: true });
  const auth = createAuth(config);

  app.setErrorHandler((error: Error & { statusCode?: number }, _request, reply) => {
    const send = (code: number, message: string) => reply.code(code).send({ error: message });
    if (error instanceof ZodError) return send(400, error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; '));
    if (error instanceof NotFound) return send(404, error.message);
    if (error instanceof TooMany) return send(429, error.message);
    if (error instanceof NotAllowed) return send(409, error.message);
    if (error instanceof TmsRejected) return send(error.status === 401 || error.status === 403 ? 401 : error.status === 404 ? 404 : 422, `TMS: ${error.message}`);
    if (error instanceof TmsUnavailable) return send(503, 'The TMS is not answering. Please try again.');
    if (error.statusCode && error.statusCode < 500) return send(error.statusCode, error.message);
    // Name and stack only. Messages of unknown errors could quote customer data.
    app.log.error({ err: error.name, stack: error.stack?.split('\n').slice(1, 6) }, 'request failed');
    return send(500, 'Something went wrong');
  });

  app.get('/healthz', async () => ({ ok: true }));

  app.get('/api/session', async (request) => ({
    user: auth.user(request),
    demoLogin: config.showDemoLogin ? { user: config.opsUser, password: config.opsPassword } : null,
  }));
  app.post('/api/login', async (request, reply) => {
    const { user, password } = z.object({ user: z.string().max(100), password: z.string().max(200) }).parse(request.body);
    if (!auth.login(user, password, reply)) return reply.code(401).send({ error: 'Wrong user name or password' });
    return { user };
  });
  app.post('/api/logout', async (_request, reply) => (auth.logout(reply), { ok: true }));

  app.post(webhookPath(config), async (request) => {
    const body = request.body as { awb?: unknown; data?: { awb?: unknown }; ndr?: { awb?: unknown } } | null;
    const awb = body?.awb ?? body?.data?.awb ?? body?.ndr?.awb;
    if (typeof awb === 'string' && awb.length <= 100) void sync.onWebhook(awb).catch(() => app.log.warn('webhook lookup failed, the poll will catch it'));
    return { ok: true };
  });

  chatRoutes(app, conversations);
  if (config.evalHooks) evalRoutes(app, conversations);
  app.register(async (scoped) => opsRoutes(scoped, { conversations, db, config, auth }), { prefix: '/api/ops' });

  const web = fileURLToPath(new URL('../web/dist', import.meta.url));
  if (existsSync(web)) app.register(fastifyStatic, {
      root: web,
      preCompressed: true,
      cacheControl: false,
      // Built files have a hash in their name, so they never change. The page itself must be checked each time.
      setHeaders: (reply, path) => void reply.header('cache-control', path.includes('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache'),
    });
  app.setNotFoundHandler((request, reply) => {
    // Pages are routed in the browser: /, /chat/:token.
    if (request.method === 'GET' && !request.url.startsWith('/api/') && existsSync(web)) return reply.sendFile('index.html');
    return reply.code(404).send({ error: 'Not found' });
  });
  return app;
}
