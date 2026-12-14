import { z } from 'zod';
import type { FastifyInstance } from 'fastify';
import { type Db, one, audit } from './db.js';
import { fail } from './errors.js';
import { seatMap, holdSeats, confirmHold, cancelBooking } from './ledger.js';

const id = z.coerce.number().int().positive();
export const segment = z.object({ from: z.coerce.number().int().min(0), to: z.coerce.number().int().min(1) });
export const holdSchema = z.object({ tripId: z.number().int(), fromSeq: z.number().int().min(0), toSeq: z.number().int().min(1), seatIds: z.array(z.string()).min(1).max(6) });
export const confirmSchema = z.object({
  holdId: z.uuid(),
  contactPhone: z.string().regex(/^[6-9]\d{9}$/),
  passengers: z.array(z.object({ seatId: z.string(), name: z.string().min(1).max(80), age: z.number().int().min(0).max(120), gender: z.enum(['M', 'F', 'O']) })).min(1).max(6),
});
const cancelSchema = z.object({ seatIds: z.array(z.string()).min(1).optional() });

export async function operatorByCode(db: Db, code: string) {
  return (await one<{ id: number; name: string }>(db, 'select id, name from operators where code = $1', [code])) ?? fail(404, 'Operator not found');
}

export async function bookingDetail(db: Db, operatorId: number, pnr: string) {
  return (
    (await one(
      db,
      `select b.pnr, b.status, b.channel, b.contact_phone, b.total_paise, b.refund_paise, b.created_at, t.departs_at, t.departs_at + make_interval(mins => f.offset_min) as boards_at, t.departs_at + make_interval(mins => d.offset_min) as arrives_at, r.name as route,
              fs.name as boarding, ts.name as drop,
              json_agg(json_build_object('seatId', bs.seat_id, 'name', bs.passenger_name, 'age', bs.age, 'gender', bs.gender, 'farePaise', bs.fare_paise, 'status', bs.status) order by bs.seat_id) as passengers
         from bookings b join trips t on t.id = b.trip_id join routes r on r.id = t.route_id
         join route_stops f on f.route_id = r.id and f.seq = b.from_seq join stops fs on fs.id = f.stop_id
         join route_stops d on d.route_id = r.id and d.seq = b.to_seq join stops ts on ts.id = d.stop_id
         join booking_seats bs on bs.booking_id = b.id
        where b.pnr = $1 and b.operator_id = $2
        group by b.id, t.departs_at, f.offset_min, d.offset_min, r.name, fs.name, ts.name`,
      [pnr, operatorId],
    )) ?? fail(404, 'Booking not found')
  );
}

export function register(app: FastifyInstance, db: Db) {
  const staff = { preHandler: app.requireRole('owner', 'manager', 'clerk') };
  const sellers = { preHandler: app.requireRole('owner', 'manager', 'clerk', 'agent') };
  const setup = { preHandler: app.requireRole('owner', 'manager') };
  const crew = { preHandler: app.requireRole('owner', 'manager', 'clerk', 'crew') };

  app.get<{ Params: { id: string }; Querystring: unknown }>('/api/trips/:id/seats', sellers, async req => {
    const s = segment.parse(req.query);
    const agent = req.user.role === 'agent';
    return seatMap(db, req.user.op, id.parse(req.params.id), s.from, s.to, { channel: agent ? 'agent' : 'counter', detail: !agent });
  });

  app.post('/api/holds', sellers, async req =>
    holdSeats(db, req.user.op, { ...holdSchema.parse(req.body), channel: req.user.role === 'agent' ? 'agent' : 'counter' }),
  );

  app.delete<{ Params: { id: string } }>('/api/holds/:id', sellers, async req => {
    await db.query(`delete from holds where id = $1 and operator_id = $2 and ($3 <> 'agent' or channel = 'agent')`, [z.uuid().parse(req.params.id), req.user.op, req.user.role]);
    return { released: true };
  });

  app.post('/api/bookings', staff, async req => confirmHold(db, req.user.op, { ...confirmSchema.parse(req.body), userId: req.user.sub }));

  app.get<{ Params: { pnr: string } }>('/api/bookings/:pnr', staff, async req => bookingDetail(db, req.user.op, req.params.pnr));

  app.post<{ Params: { pnr: string } }>('/api/bookings/:pnr/cancel', staff, async req =>
    cancelBooking(db, req.user.op, req.params.pnr, cancelSchema.parse(req.body ?? {}).seatIds, req.user.sub),
  );

  app.get<{ Params: { id: string } }>('/api/trips/:id/manifest', crew, async req =>
    (await db.query(
      `select bs.seat_id, bs.passenger_name, bs.age, bs.gender, bs.boarded_at, b.pnr, b.contact_phone, b.channel, fs.name as boarding, ts.name as drop
         from bookings b join booking_seats bs on bs.booking_id = b.id join trips t on t.id = b.trip_id
         join route_stops f on f.route_id = t.route_id and f.seq = b.from_seq join stops fs on fs.id = f.stop_id
         join route_stops d on d.route_id = t.route_id and d.seq = b.to_seq join stops ts on ts.id = d.stop_id
        where b.trip_id = $1 and b.operator_id = $2 and bs.status = 'confirmed'
        order by b.from_seq, bs.seat_id`,
      [id.parse(req.params.id), req.user.op],
    )).rows,
  );

  const blockSchema = z.object({
    seatIds: z.array(z.string()).min(1).max(60),
    channel: z.string().regex(/^(counter|online|agent|ota(:[a-z0-9_-]+)?)$/).nullable(),
    reason: z.string().trim().max(120).optional(),
    releaseHoursBefore: z.number().int().min(0).max(720).optional(),
  });
  const seatIdsSchema = z.object({ seatIds: z.array(z.string()).min(1).max(60) });
  const boardingSchema = z.object({ pnr: z.string().length(8), seatIds: z.array(z.string()).min(1).max(6).optional(), boarded: z.boolean() });

  app.put<{ Params: { id: string } }>('/api/trips/:id/blocks', setup, async req => {
    const tripId = id.parse(req.params.id);
    const body = blockSchema.parse(req.body);
    const seatIds = [...new Set(body.seatIds)].sort();
    return db.tx(async tx => {
      const trip = (await one<{ status: string; layout: { id: string }[]; release_at: Date | null; released: boolean }>(
        tx,
        `select t.status, b.layout, t.departs_at - make_interval(hours => $3) as release_at, t.departs_at - make_interval(hours => $3) <= now() as released
           from trips t join buses b on b.id = t.bus_id where t.id = $1 and t.operator_id = $2`,
        [tripId, req.user.op, body.releaseHoursBefore ?? 0],
      )) ?? fail(404, 'Trip not found');
      if (trip.status !== 'scheduled') fail(409, 'Trip is not open for booking');
      if (body.releaseHoursBefore !== undefined && trip.released) fail(400, 'That release time has already passed');
      const known = new Set(trip.layout.map(s => s.id));
      const unknown = seatIds.filter(s => !known.has(s));
      if (unknown.length) fail(400, `Seat ${unknown.join(', ')} is not in the layout`);
      await tx.query('select 1 from seat_inventory where trip_id = $1 and seat_id = any($2) order by seat_id for update', [tripId, seatIds]);
      const busy = (await tx.query<{ seat_id: string }>(
        `select seat_id from seat_inventory where trip_id = $1 and seat_id = any($2) and booked <> 0
         union select hs.seat_id from hold_seats hs join holds h on h.id = hs.hold_id where hs.trip_id = $1 and hs.seat_id = any($2) and h.expires_at > now()`,
        [tripId, seatIds],
      )).rows.map(r => r.seat_id);
      if (busy.length) fail(409, `Seat ${busy.sort().join(', ')} is booked or being booked; cancel or wait before blocking`);
      for (const seatId of seatIds) {
        await tx.query(
          `insert into seat_blocks (trip_id, seat_id, channel, reason, release_at, created_by) values ($1, $2, $3, $4, $5, $6)
           on conflict (trip_id, seat_id) do update set channel = excluded.channel, reason = excluded.reason, release_at = excluded.release_at,
             created_by = excluded.created_by, created_at = now()`,
          [tripId, seatId, body.channel, body.reason ?? null, body.releaseHoursBefore === undefined ? null : trip.release_at, req.user.sub],
        );
      }
      await tx.query('insert into sync_events (operator_id, trip_id) values ($1, $2)', [req.user.op, tripId]);
      await audit(tx, req.user.op, req.user.sub, 'seats.blocked', { tripId, seatIds, channel: body.channel, releaseHoursBefore: body.releaseHoursBefore });
      return { blocked: seatIds, channel: body.channel, releaseAt: body.releaseHoursBefore === undefined ? null : trip.release_at };
    });
  });

  app.post<{ Params: { id: string } }>('/api/trips/:id/blocks/release', setup, async req => {
    const tripId = id.parse(req.params.id);
    const { seatIds } = seatIdsSchema.parse(req.body);
    return db.tx(async tx => {
      if (!(await one(tx, 'select 1 from trips where id = $1 and operator_id = $2', [tripId, req.user.op]))) fail(404, 'Trip not found');
      const { rows } = await tx.query<{ seat_id: string }>('delete from seat_blocks where trip_id = $1 and seat_id = any($2) returning seat_id', [tripId, seatIds]);
      if (rows.length) {
        await tx.query('insert into sync_events (operator_id, trip_id) values ($1, $2)', [req.user.op, tripId]);
        await audit(tx, req.user.op, req.user.sub, 'seats.released', { tripId, seatIds: rows.map(r => r.seat_id) });
      }
      return { released: rows.map(r => r.seat_id).sort() };
    });
  });

  app.post<{ Params: { id: string } }>('/api/trips/:id/boarding', crew, async req => {
    const tripId = id.parse(req.params.id);
    const body = boardingSchema.parse(req.body);
    return db.tx(async tx => {
      const booking = (await one<{ id: number; status: string; trip_status: string }>(
        tx,
        'select b.id, b.status, t.status as trip_status from bookings b join trips t on t.id = b.trip_id where b.pnr = $1 and b.trip_id = $2 and b.operator_id = $3',
        [body.pnr.toUpperCase(), tripId, req.user.op],
      )) ?? fail(404, 'Booking not found on this trip');
      if (booking.trip_status === 'cancelled') fail(409, 'Trip is cancelled');
      const seats = (await tx.query<{ seat_id: string; status: string }>(
        `select seat_id, status from booking_seats where booking_id = $1 and (seat_id = any($2) or ($2::text[] is null and status = 'confirmed'))`,
        [booking.id, body.seatIds ?? null],
      )).rows;
      if (!seats.length || (body.seatIds && seats.length !== new Set(body.seatIds).size)) fail(400, 'Seat is not part of this booking');
      const cancelled = seats.filter(s => s.status !== 'confirmed').map(s => s.seat_id);
      if (cancelled.length) fail(409, `Seat ${cancelled.join(', ')} is cancelled`);
      const ids = seats.map(s => s.seat_id);
      await tx.query(
        `update booking_seats set boarded_at = case when $3 then coalesce(boarded_at, now()) else null end where booking_id = $1 and seat_id = any($2)`,
        [booking.id, ids, body.boarded],
      );
      await audit(tx, req.user.op, req.user.sub, body.boarded ? 'passenger.boarded' : 'passenger.unboarded', { pnr: body.pnr, seats: ids });
      return { pnr: body.pnr.toUpperCase(), seats: ids, boarded: body.boarded };
    });
  });

  const publicLimit = { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } };

  app.get<{ Params: { code: string }; Querystring: unknown }>('/public/:code/search', publicLimit, async req => {
    const op = await operatorByCode(db, req.params.code);
    const q = z.object({ from: id, to: id, date: z.iso.date() }).parse(req.query);
    return (await db.query(
      `select t.id as trip_id, r.name as route, b.name as bus, b.amenities, f.seq as from_seq, d.seq as to_seq,
              t.departs_at + make_interval(mins => f.offset_min) as boards_at,
              t.departs_at + make_interval(mins => d.offset_min) as arrives_at,
              (select min(amount_paise) from fares x where x.route_id = r.id and x.from_seq = f.seq and x.to_seq = d.seq) as from_paise
         from trips t join routes r on r.id = t.route_id join buses b on b.id = t.bus_id
         join route_stops f on f.route_id = r.id and f.stop_id = $2
         join route_stops d on d.route_id = r.id and d.stop_id = $3 and d.seq > f.seq
        where t.operator_id = $1 and t.travel_date = $4 and t.status = 'scheduled'
          and t.departs_at + make_interval(mins => f.offset_min) > now()
        order by boards_at`,
      [op.id, q.from, q.to, q.date],
    )).rows;
  });

  app.get<{ Params: { code: string } }>('/public/:code', publicLimit, async req => ({ name: (await operatorByCode(db, req.params.code)).name }));

  app.get<{ Params: { code: string } }>('/public/:code/stops', publicLimit, async req => {
    const op = await operatorByCode(db, req.params.code);
    return (await db.query('select id, name, city from stops where operator_id = $1 order by city, name', [op.id])).rows;
  });

  app.get<{ Params: { code: string; id: string }; Querystring: unknown }>('/public/:code/trips/:id/seats', publicLimit, async req => {
    const op = await operatorByCode(db, req.params.code);
    const s = segment.parse(req.query);
    const map = await seatMap(db, op.id, id.parse(req.params.id), s.from, s.to, { channel: 'online' });
    return { ...map, seats: map.seats.map(seat => ({ ...seat, state: ['held', 'blocked'].includes(seat.state) ? 'booked' : seat.state })) };
  });

  app.post<{ Params: { code: string } }>('/public/:code/holds', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async req => {
    const op = await operatorByCode(db, req.params.code);
    return holdSeats(db, op.id, { ...holdSchema.parse(req.body), channel: 'online' });
  });

  app.get<{ Params: { code: string; pnr: string }; Querystring: { phone?: string } }>('/public/:code/bookings/:pnr', publicLimit, async req => {
    const op = await operatorByCode(db, req.params.code);
    const booking = await bookingDetail(db, op.id, req.params.pnr);
    if (booking.contact_phone !== req.query.phone) fail(404, 'Booking not found');
    return booking;
  });
}
