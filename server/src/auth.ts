import { createHash, randomInt, timingSafeEqual } from 'node:crypto';
import nodemailer from 'nodemailer';
import { z } from 'zod';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { type Db, one } from './db.js';
import { fail } from './errors.js';

export type Role = 'owner' | 'manager' | 'clerk' | 'agent' | 'crew' | 'platform';

declare module '@fastify/jwt' {
  interface FastifyJWT {
    payload: { sub: number; op: number; role: Role; via?: number };
    user: { sub: number; op: number; role: Role; via?: number };
  }
}

declare module 'fastify' {
  interface FastifyInstance {
    requireRole(...roles: Role[]): (req: FastifyRequest, reply: FastifyReply) => Promise<void>;
  }
}

export interface SmsSender {
  send(phone: string, message: string, code: string): Promise<void>;
}

export interface MailSender {
  send(to: string, subject: string, text: string): Promise<void>;
}

export type Msg91Widget = { widgetId: string; tokenAuth: string; authKey: string };

const noSms: SmsSender = { async send() {} };

export async function msg91Check(authKey: string, accessToken: string, mobile: string): Promise<{ result: 'ok' | 'rejected' | 'other-number'; reason?: string }> {
  const res = await fetch('https://control.msg91.com/api/v5/widget/verifyAccessToken', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ authkey: authKey, 'access-token': accessToken }),
  });
  const body = (await res.json().catch(() => ({}))) as { type?: string; message?: string; code?: string | number };
  if (!res.ok || body.type !== 'success') return { result: 'rejected', reason: `${res.status} ${body.code ?? ''} ${body.message ?? ''}`.trim() };
  const claims = Buffer.from(accessToken.split('.')[1] ?? '', 'base64url').toString();
  // shortcut: MSG91 does not document which field holds the verified number, so we look for it in the reply and the token; use that field once confirmed.
  return { result: `${JSON.stringify(body)} ${claims}`.includes(`91${mobile}`) ? 'ok' : 'other-number' };
}

export function smtpMail(transport: string | object, from: string): MailSender {
  const mailer = nodemailer.createTransport(transport as string);
  return {
    async send(to, subject, text) {
      await mailer.sendMail({ from, to, subject, text });
    },
  };
}

export function codeSendersFromEnv(env = process.env): { sms: SmsSender; mail?: MailSender; widget?: Msg91Widget } {
  const widget = env.MSG91_WIDGET_ID && env.MSG91_WIDGET_TOKEN && env.MSG91_AUTHKEY
    ? { widgetId: env.MSG91_WIDGET_ID, tokenAuth: env.MSG91_WIDGET_TOKEN, authKey: env.MSG91_AUTHKEY }
    : undefined;
  const mail = env.SMTP_URL ? smtpMail(env.SMTP_URL, env.MAIL_FROM ?? 'BusOps <no-reply@localhost>') : undefined;
  if (!widget && !mail) throw new Error('Login codes need the MSG91 widget (MSG91_WIDGET_ID, MSG91_WIDGET_TOKEN, MSG91_AUTHKEY) or email (SMTP_URL)');
  return { sms: noSms, mail, widget };
}

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
export const phone = z.string().regex(/^[6-9]\d{9}$/, 'Enter a 10-digit Indian mobile number');
export const optionalEmail = z.string().trim().toLowerCase().max(120).pipe(z.union([z.literal(''), z.email('Enter a valid email address')])).optional().transform(v => v || null);
const requestSchema = z.object({ operatorCode: z.string().min(2), phone });
const verifySchema = requestSchema.extend({ code: z.string().regex(/^\d{6}$/) });
const widgetSchema = requestSchema.extend({ accessToken: z.string().min(10).max(4000) });

const OTP_TTL_MIN = 5;
const OTP_MAX_ATTEMPTS = 5;

async function findUser(db: Db, operatorCode: string, mobile: string) {
  return one<{ id: number; operator_id: number; role: Role; email: string | null }>(
    db,
    'select u.id, u.operator_id, u.role, u.email from users u join operators o on o.id = u.operator_id where o.code = $1 and u.phone = $2 and u.active',
    [operatorCode, mobile],
  );
}

export function register(app: FastifyInstance, db: Db, sms: SmsSender, mail?: MailSender, widget?: Msg91Widget) {
  app.decorate('requireRole', (...roles: Role[]) => async (req: FastifyRequest) => {
    await req.jwtVerify().catch(() => fail(401, 'Sign in required'));
    if (!roles.includes(req.user.role)) fail(403, 'Not allowed for your role');
  });

  const limited = { config: { rateLimit: { max: 5, timeWindow: '10 minutes', keyGenerator: (req: FastifyRequest) => `${req.ip}:${(req.body as { phone?: string })?.phone}` } } };

  app.post('/api/auth/otp', limited, async req => {
    const body = requestSchema.parse(req.body);
    const user = await findUser(db, body.operatorCode, body.phone);
    if (user) {
      const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
      await db.query(
        `insert into otp_codes (user_id, code_hash, expires_at) values ($1, $2, now() + make_interval(mins => $3))
         on conflict (user_id) do update set code_hash = excluded.code_hash, expires_at = excluded.expires_at, attempts = 0`,
        [user.id, sha256(code), OTP_TTL_MIN],
      );
      const message = `${code} is your BusOps login code. It expires in ${OTP_TTL_MIN} minutes.`;
      const sends = [sms.send(body.phone, message, code)];
      if (mail && user.email) sends.push(mail.send(user.email, 'Your BusOps login code', message));
      const results = await Promise.allSettled(sends);
      for (const r of results) if (r.status === 'rejected') req.log.error(r.reason, 'login code not sent');
      if (results.every(r => r.status === 'rejected')) fail(502, 'Could not send the login code. Try again in a minute.');
    }
    return { sent: true };
  });

  app.post('/api/auth/verify', limited, async req => {
    const body = verifySchema.parse(req.body);
    const user = (await findUser(db, body.operatorCode, body.phone)) ?? fail(401, 'Wrong or expired code');
    const otp = await one<{ code_hash: string; live: boolean; attempts: number }>(
      db,
      'update otp_codes set attempts = attempts + 1 where user_id = $1 returning code_hash, attempts, expires_at > now() as live',
      [user.id],
    );
    const match = !!otp && timingSafeEqual(Buffer.from(otp.code_hash), Buffer.from(sha256(body.code)));
    if (!otp || !otp.live || otp.attempts > OTP_MAX_ATTEMPTS || !match) fail(401, 'Wrong or expired code');
    await db.query('delete from otp_codes where user_id = $1', [user.id]);
    return { token: app.jwt.sign({ sub: user.id, op: user.operator_id, role: user.role }, { expiresIn: '12h' }), role: user.role };
  });

  app.get('/api/auth/widget', async () => (widget ? { widgetId: widget.widgetId, tokenAuth: widget.tokenAuth } : {}));

  app.post('/api/auth/msg91', limited, async req => {
    const sms = widget ?? fail(404, 'SMS login is not set up');
    const body = widgetSchema.parse(req.body);
    const user = (await findUser(db, body.operatorCode, body.phone)) ?? fail(401, 'Wrong or expired code');
    const check = await msg91Check(sms.authKey, body.accessToken, body.phone);
    if (check.result === 'rejected') req.log.warn(`MSG91 rejected the login token: ${check.reason}`);
    if (check.result === 'other-number') req.log.warn('MSG91 token did not match the phone number signing in');
    if (check.result !== 'ok') fail(401, 'Wrong or expired code');
    return { token: app.jwt.sign({ sub: user.id, op: user.operator_id, role: user.role }, { expiresIn: '12h' }), role: user.role };
  });
}
