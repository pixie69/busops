import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { type Db, one, audit } from './db.js';
import { fail } from './errors.js';
import { confirmHold, cancelBooking } from './ledger.js';
import { confirmSchema } from './bookings.js';
import { optionalEmail } from './auth.js';

const id = z.coerce.number().int().positive();
const agentSchema = z.object({ name: z.string().trim().min(1).max(80), phone: z.string().regex(/^[6-9]\d{9}$/), email: optionalEmail, commissionBp: z.number().int().min(0).max(5000) });
const updateSchema = z.object({ commissionBp: z.number().int().min(0).max(5000).optional(), active: z.boolean().optional(), email: optionalEmail.optional() });
const linkedAgents = `select u.id from users me join users u on u.phone = me.phone and u.role = 'agent' and u.active where me.id = $1`;

export function register(app: FastifyInstance, db: Db) {
  const setup = { preHandler: app.requireRole('owner', 'manager') };
  const agent = { preHandler: app.requireRole('agent') };

  app.get('/api/agents', setup, async req =>
    (await db.query(
      `select u.id, u.name, u.phone, u.email, u.active, a.commission_bp,
              (select count(*)::int from bookings b where b.booked_by = u.id and b.created_at > now() - interval '30 days') as bookings_30d
         from users u join agent_accounts a on a.user_id = u.id where u.operator_id = $1 order by u.name`,
      [req.user.op],
    )).rows,
  );

  app.post('/api/agents', setup, async req => {
    const body = agentSchema.parse(req.body);
    return db.tx(async tx => {
      if (await one(tx, 'select 1 from users where operator_id = $1 and phone = $2', [req.user.op, body.phone])) fail(409, 'A user with this phone number already exists');
      const user = (await one<{ id: number }>(tx, `insert into users (operator_id, phone, name, email, role) values ($1, $2, $3, $4, 'agent') returning id`, [req.user.op, body.phone, body.name, body.email]))!;
      await tx.query('insert into agent_accounts (user_id, operator_id, commission_bp) values ($1, $2, $3)', [user.id, req.user.op, body.commissionBp]);
      await audit(tx, req.user.op, req.user.sub, 'agent.created', { agentId: user.id, commissionBp: body.commissionBp });
      return { id: user.id };
    });
  });

  app.patch<{ Params: { id: string } }>('/api/agents/:id', setup, async req => {
    const agentId = id.parse(req.params.id);
    const body = updateSchema.parse(req.body);
    return db.tx(async tx => {
      if (!(await one(tx, 'select 1 from agent_accounts where user_id = $1 and operator_id = $2', [agentId, req.user.op]))) fail(404, 'Agent not found');
      if (body.commissionBp !== undefined) await tx.query('update agent_accounts set commission_bp = $2 where user_id = $1', [agentId, body.commissionBp]);
      if (body.active !== undefined) await tx.query('update users set active = $2 where id = $1', [agentId, body.active]);
      if (body.email !== undefined) await tx.query('update users set email = $2 where id = $1', [agentId, body.email]);
      await audit(tx, req.user.op, req.user.sub, 'agent.updated', { agentId, ...body });
      return { updated: true };
    });
  });

  app.get('/api/agent/me', agent, async req =>
    (await one(db, 'select u.name, a.commission_bp, a.operator_id from agent_accounts a join users u on u.id = a.user_id where a.user_id = $1', [req.user.sub])) ??
    fail(404, 'Agent account not found'),
  );

  app.get('/api/agent/operators', agent, async req =>
    (await db.query(
      `select o.id, o.name, o.logo_url, a.commission_bp from users u join operators o on o.id = u.operator_id join agent_accounts a on a.user_id = u.id
        where u.id in (${linkedAgents}) order by o.name`,
      [req.user.sub],
    )).rows,
  );

  app.post('/api/agent/switch', agent, async req => {
    const { operatorId } = z.object({ operatorId: z.number().int().positive() }).parse(req.body);
    const user = (await one<{ id: number }>(db, `select id from users where id in (${linkedAgents}) and operator_id = $2`, [req.user.sub, operatorId])) ?? fail(404, 'Operator not found');
    return { token: app.jwt.sign({ sub: user.id, op: operatorId, role: 'agent' }, { expiresIn: '12h' }) };
  });

  app.get('/api/agent/bookings', agent, async req =>
    (await db.query(
      `select b.pnr, b.status, b.total_paise, b.refund_paise, b.contact_phone, b.created_at, t.departs_at, r.name as route, o.name as operator,
              (select string_agg(seat_id, ', ' order by seat_id) from booking_seats bs where bs.booking_id = b.id and bs.status = 'confirmed') as seats
         from bookings b join trips t on t.id = b.trip_id join routes r on r.id = t.route_id join operators o on o.id = b.operator_id
        where b.booked_by in (${linkedAgents}) order by b.created_at desc limit 100`,
      [req.user.sub],
    )).rows,
  );

  app.post('/api/agent/bookings', agent, async req => {
    const body = confirmSchema.parse(req.body);
    return db.tx(async tx => {
      const { commission_bp } = (await one<{ commission_bp: number }>(tx, 'select commission_bp from agent_accounts where user_id = $1', [req.user.sub])) ?? fail(404, 'Agent account not found');
      const booking = await confirmHold(tx, req.user.op, { ...body, userId: req.user.sub });
      const commission = Math.floor((booking.totalPaise * commission_bp) / 10_000);
      await tx.query('update bookings set commission_bp = $2 where pnr = $1', [booking.pnr, commission_bp]);
      return { ...booking, commissionPaise: commission };
    });
  });

  app.post<{ Params: { pnr: string } }>('/api/agent/bookings/:pnr/cancel', agent, async req => {
    const seatIds = z.object({ seatIds: z.array(z.string()).min(1).optional() }).parse(req.body ?? {}).seatIds;
    return db.tx(async tx => {
      const booking = (await one<{ operator_id: number; booked_by: number }>(tx, `select operator_id, booked_by from bookings where booked_by in (${linkedAgents}) and pnr = $2`, [req.user.sub, req.params.pnr])) ?? fail(404, 'Booking not found');
      return cancelBooking(tx, booking.operator_id, req.params.pnr, seatIds, booking.booked_by);
    });
  });
}
