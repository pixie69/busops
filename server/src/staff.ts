import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { type Db, one, audit } from './db.js';
import { fail } from './errors.js';
import { optionalEmail, phone } from './auth.js';

const staffRole = z.enum(['manager', 'clerk', 'crew']);
const addSchema = z.object({ name: z.string().trim().min(1).max(80), phone, email: optionalEmail, role: staffRole });
const updateSchema = z.object({ email: optionalEmail.optional(), active: z.boolean().optional(), role: staffRole.optional() });

export function register(app: FastifyInstance, db: Db) {
  const owner = { preHandler: app.requireRole('owner') };

  app.get('/api/staff', owner, async req =>
    (await db.query(
      `select id, name, phone, email, role, active, id = $2 as me from users
        where operator_id = $1 and role in ('owner', 'manager', 'clerk', 'crew') order by role = 'owner' desc, name`,
      [req.user.op, req.user.sub],
    )).rows,
  );

  app.post('/api/staff', owner, async req => {
    const body = addSchema.parse(req.body);
    if (await one(db, 'select 1 from users where operator_id = $1 and phone = $2', [req.user.op, body.phone])) fail(409, 'A user with this phone number already exists');
    const user = (await one<{ id: number }>(db, 'insert into users (operator_id, phone, name, email, role) values ($1, $2, $3, $4, $5) returning id', [req.user.op, body.phone, body.name, body.email, body.role]))!;
    await audit(db, req.user.op, req.user.sub, 'staff.created', { userId: user.id, role: body.role });
    return { id: user.id };
  });

  app.patch<{ Params: { id: string } }>('/api/staff/:id', owner, async req => {
    const userId = z.coerce.number().int().positive().parse(req.params.id);
    const body = updateSchema.parse(req.body);
    const target = (await one<{ role: string }>(db, `select role from users where id = $1 and operator_id = $2 and role in ('owner', 'manager', 'clerk', 'crew')`, [userId, req.user.op])) ?? fail(404, 'Staff member not found');
    if (target.role === 'owner' && (body.active !== undefined || body.role !== undefined)) fail(403, 'The owner can only change their email here');
    if (body.email !== undefined) await db.query('update users set email = $2 where id = $1', [userId, body.email]);
    if (body.active !== undefined) await db.query('update users set active = $2 where id = $1', [userId, body.active]);
    if (body.role !== undefined) await db.query('update users set role = $2 where id = $1', [userId, body.role]);
    await audit(db, req.user.op, req.user.sub, 'staff.updated', { userId, ...body });
    return { updated: true };
  });
}
