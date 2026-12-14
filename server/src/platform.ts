import { z } from 'zod';
import type { FastifyInstance } from 'fastify';
import { type Db, audit, one } from './db.js';
import { fail } from './errors.js';
import { phone, optionalEmail } from './auth.js';

const operatorSchema = z.object({
  code: z.string().trim().toLowerCase().regex(/^[a-z0-9-]{2,30}$/, 'Use 2 to 30 letters, numbers or dashes'),
  name: z.string().trim().min(1).max(80),
  ownerName: z.string().trim().min(1).max(80),
  ownerPhone: phone,
  ownerEmail: optionalEmail,
});

export function register(app: FastifyInstance, db: Db) {
  const platform = { preHandler: app.requireRole('platform') };

  app.get('/api/platform/operators', platform, async req =>
    (
      await db.query(
        `select o.id, o.code, o.name,
           (select phone from users where operator_id = o.id and role = 'owner' order by id limit 1) as owner_phone,
           (select count(*)::int from buses where operator_id = o.id) as buses,
           (select count(*)::int from routes where operator_id = o.id) as routes,
           (select count(*)::int from schedules where operator_id = o.id) as schedules,
           (select count(*)::int from users where operator_id = o.id and role = 'agent' and active) as agents,
           (select count(*)::int from ota_channels where operator_id = o.id and active) as otas,
           (select count(*)::int from bookings where operator_id = o.id and status = 'confirmed' and created_at > now() - interval '7 days') as bookings_week
         from operators o where o.id <> $1 order by o.name`,
        [req.user.op],
      )
    ).rows,
  );

  app.post('/api/platform/operators', platform, async req => {
    const body = operatorSchema.parse(req.body);
    return db.tx(async tx => {
      const op = (await one<{ id: number }>(tx, 'insert into operators (code, name) values ($1, $2) on conflict (code) do nothing returning id', [body.code, body.name])) ?? fail(409, 'That operator code is taken');
      await tx.query(`insert into users (operator_id, phone, name, email, role) values ($1, $2, $3, $4, 'owner')`, [op.id, body.ownerPhone, body.ownerName, body.ownerEmail]);
      await audit(tx, op.id, null, 'platform.operator_created', { by: req.user.sub });
      return { id: op.id, code: body.code };
    });
  });

  app.post<{ Params: { id: string } }>('/api/platform/operators/:id/open', platform, async req => {
    const id = z.coerce.number().int().parse(req.params.id);
    const owner =
      (await one<{ id: number }>(db, `select id from users where operator_id = $1 and role = 'owner' and active order by id limit 1`, [id])) ??
      fail(404, 'This operator has no active owner');
    await audit(db, id, null, 'platform.opened', { by: req.user.sub });
    return { token: app.jwt.sign({ sub: owner.id, op: id, role: 'owner', via: req.user.sub }, { expiresIn: '2h' }) };
  });
}
