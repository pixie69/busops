import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import Fastify from 'fastify';
import jwt from '@fastify/jwt';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import { ZodError } from 'zod';
import type { Db } from './db.js';
import { AppError } from './errors.js';
import * as auth from './auth.js';
import * as staff from './staff.js';
import * as inventory from './inventory.js';
import * as bookings from './bookings.js';
import * as payments from './payments.js';
import * as ota from './ota.js';
import * as reports from './reports.js';
import * as agents from './agents.js';
import * as platform from './platform.js';

declare module 'fastify' {
  interface FastifyRequest {
    rawBody?: string;
  }
}

export type AppOptions = { sms?: auth.SmsSender; mail?: auth.MailSender; widget?: auth.Msg91Widget; gateway?: payments.PaymentGateway | null; logger?: boolean };

export async function buildApp(db: Db, opts: AppOptions = {}) {
  const secret = process.env.JWT_SECRET ?? (process.env.NODE_ENV === 'production' ? undefined : randomBytes(32).toString('hex'));
  if (!secret) throw new Error('JWT_SECRET is required in production');

  const app = Fastify({ logger: opts.logger ?? false, trustProxy: true });

  app.addContentTypeParser('application/json', { parseAs: 'string' }, (req, body, done) => {
    req.rawBody = body as string;
    try {
      done(null, body ? JSON.parse(body as string) : {});
    } catch {
      done(new AppError(400, 'Invalid JSON'), undefined);
    }
  });

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof ZodError) return reply.status(400).send({ error: 'Invalid request', issues: err.issues.map(i => ({ path: i.path.join('.'), message: i.message })) });
    if (err instanceof AppError) return reply.status(err.status).send({ error: err.message });
    if ((err as any).statusCode === 429) return reply.status(429).send({ error: 'Too many requests, try again shortly' });
    req.log.error(err);
    return reply.status(500).send({ error: 'Something went wrong' });
  });

  await app.register(jwt, { secret });
  await app.register(rateLimit, { global: false, hook: 'preHandler' });

  const senders = opts.sms ? { sms: opts.sms, mail: opts.mail, widget: opts.widget } : auth.codeSendersFromEnv();
  auth.register(app, db, senders.sms, senders.mail, senders.widget);
  inventory.register(app, db);
  bookings.register(app, db);
  payments.register(app, db, opts.gateway === undefined ? payments.gatewayFromEnv() : opts.gateway);
  ota.register(app, db);
  reports.register(app, db);
  agents.register(app, db);
  staff.register(app, db);
  platform.register(app, db);

  app.get('/health', async () => ({ ok: true }));

  const web = fileURLToPath(new URL('../../web/dist', import.meta.url));
  if (existsSync(web)) {
    await app.register(fastifyStatic, { root: web });
    app.setNotFoundHandler((req, reply) => (req.url.startsWith('/api') ? reply.status(404).send({ error: 'Not found' }) : reply.sendFile('index.html')));
  }

  return app;
}
