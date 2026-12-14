import { z } from 'zod';
import type { FastifyInstance } from 'fastify';
import { type Db, one, audit } from './db.js';
import { fail } from './errors.js';
import { rowSpan } from './ledger.js';

const seatSchema = z.object({
  id: z.string().min(1).max(8),
  deck: z.enum(['lower', 'upper']),
  row: z.number().int().min(0).max(29),
  col: z.number().int().min(0).max(7),
  type: z.enum(['seater', 'semi_sleeper', 'sleeper']),
  ladies: z.boolean().optional(),
});

const deck = z.enum(['lower', 'upper']);
const fixtureSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('toilet'), deck, row: z.number().int().min(0).max(28), col: z.number().int().min(0).max(7), w: z.number().int().min(1).max(2) }),
  z.object({ kind: z.literal('exit'), deck, row: z.number().int().min(0).max(29), side: z.enum(['left', 'right', 'aisle', 'back']), col: z.number().int().min(0).max(7).optional() }),
]);

const cellsOf = (s: { deck: string; row: number; col: number }, w: number, h: number) =>
  Array.from({ length: w * h }, (_, i) => `${s.deck}:${s.row + Math.floor(i / w)}:${s.col + (i % w)}`);

const busSchema = z
  .object({
    regNo: z.string().min(4),
    name: z.string().min(1),
    layout: z
      .array(seatSchema)
      .min(1)
      .max(80)
      .refine(l => new Set(l.map(s => s.id)).size === l.length, 'Seat ids must be unique')
      .refine(l => l.every(s => s.row + rowSpan(s) <= 30), 'A deck has at most 30 rows'),
    fixtures: z.array(fixtureSchema).max(20).default([]),
    amenities: z.array(z.string()).default([]),
  })
  .refine(b => {
    const cells = [
      ...b.layout.flatMap(s => cellsOf(s, 1, rowSpan(s))),
      ...b.fixtures.flatMap(f => (f.kind === 'toilet' ? cellsOf(f, f.w, 2) : f.side === 'aisle' ? cellsOf({ ...f, col: f.col! }, 1, 1) : [])),
    ];
    return new Set(cells).size === cells.length;
  }, 'Two items cannot share a place')
  .refine(b => b.fixtures.every(f => f.kind !== 'exit' || (f.side === 'aisle' || f.side === 'back') === (f.col !== undefined)), 'Walkway and back exits need a column');

const stopSchema = z.object({ name: z.string().min(1), city: z.string().min(1) });

const routeSchema = z.object({
  name: z.string().min(1),
  busId: z.number().int().positive().optional(),
  stops: z
    .array(
      z.union([
        z.object({ stopId: z.number().int(), offsetMin: z.number().int().min(0) }),
        z.object({ city: z.string().trim().min(1).max(80), name: z.string().trim().min(1).max(80), offsetMin: z.number().int().min(0) }),
      ]),
    )
    .min(2)
    .max(63)
    .refine(s => s[0].offsetMin === 0 && s.every((x, i) => i === 0 || x.offsetMin > s[i - 1].offsetMin), 'Offsets start at 0 and increase'),
});

const faresSchema = z.object({
  fares: z.array(z.object({ fromSeq: z.number().int().min(0), toSeq: z.number().int().min(1), seatType: seatSchema.shape.type, amountPaise: z.number().int().min(0) })).min(1),
});

const scheduleSchema = z.object({
  routeId: z.number().int(),
  busId: z.number().int(),
  departTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  days: z.array(z.number().int().min(0).max(6)).min(1),
});

const dateRange = z.object({ from: z.iso.date(), to: z.iso.date() }).refine(r => r.from <= r.to, 'from must be on or before to');

async function owned(db: Db, table: 'routes' | 'buses' | 'schedules', id: number, operatorId: number) {
  (await one(db, `select 1 from ${table} where id = $1 and operator_id = $2`, [id, operatorId])) ?? fail(404, `${table.slice(0, -1)} not found`);
}

export async function generateTrips(db: Db, operatorId: number, scheduleId: number, from: string, to: string) {
  return db.tx(async tx => {
    await owned(tx, 'schedules', scheduleId, operatorId);
    const { rows } = await tx.query<{ id: number }>(
      `insert into trips (operator_id, schedule_id, route_id, bus_id, travel_date, departs_at)
       select s.operator_id, s.id, s.route_id, s.bus_id, d::date, (d::date + s.depart_time) at time zone 'Asia/Kolkata'
         from schedules s, generate_series($2::date, $3::date, interval '1 day') d
        where s.id = $1 and s.active and extract(dow from d)::int = any(s.days)
       on conflict (schedule_id, travel_date) do nothing
       returning id`,
      [scheduleId, from, to],
    );
    const ids = rows.map(r => r.id);
    await tx.query(
      `insert into seat_inventory (trip_id, seat_id)
       select t.id, seat->>'id' from trips t join buses b on b.id = t.bus_id, jsonb_array_elements(b.layout) seat
        where t.id = any($1)`,
      [ids],
    );
    return { created: ids.length, tripIds: ids };
  });
}

export function register(app: FastifyInstance, db: Db) {
  const setup = { preHandler: app.requireRole('owner', 'manager') };
  const staff = { preHandler: app.requireRole('owner', 'manager', 'clerk') };
  const sellers = { preHandler: app.requireRole('owner', 'manager', 'clerk', 'agent') };

  app.get('/api/buses', staff, async req => (await db.query('select * from buses where operator_id = $1 order by id', [req.user.op])).rows);
  app.post('/api/buses', setup, async req => {
    const b = busSchema.parse(req.body);
    return one(db, 'insert into buses (operator_id, reg_no, name, layout, fixtures, amenities) values ($1, $2, $3, $4, $5, $6) returning *', [req.user.op, b.regNo, b.name, JSON.stringify(b.layout), JSON.stringify(b.fixtures), b.amenities]);
  });

  app.put<{ Params: { id: string } }>('/api/buses/:id', setup, async req => {
    const busId = Number(req.params.id);
    const b = busSchema.parse(req.body);
    return db.tx(async tx => {
      await owned(tx, 'buses', busId, req.user.op);
      const before = (await one<{ layout: z.infer<typeof seatSchema>[] }>(tx, 'select layout from buses where id = $1 for update', [busId]))!.layout;
      const { rows: taken } = await tx.query<{ seat_id: string }>(
        `select distinct si.seat_id from seat_inventory si join trips t on t.id = si.trip_id
          where t.bus_id = $1 and t.departs_at > now()
            and (si.booked <> 0 or exists (select 1 from hold_seats hs join holds h on h.id = hs.hold_id where hs.trip_id = si.trip_id and hs.seat_id = si.seat_id and h.expires_at > now()))
          order by 1`,
        [busId],
      );
      const place = (x?: { deck: string; row: number; col: number; type: string }) => x && `${x.deck}:${x.row}:${x.col}:${x.type}`;
      const moved = taken.map(t => t.seat_id).filter(id => place(before.find(x => x.id === id)) !== place(b.layout.find(x => x.id === id)));
      if (moved.length) fail(409, `${moved.length === 1 ? `Seat ${moved[0]} is` : `Seats ${moved.join(', ')} are`} booked on upcoming trips, so ${moved.length === 1 ? 'it' : 'they'} must keep the same number, place and type.`);
      const ids = b.layout.map(x => x.id);
      await tx.query('delete from seat_inventory si using trips t where t.id = si.trip_id and t.bus_id = $1 and t.departs_at > now() and not (si.seat_id = any($2))', [busId, ids]);
      await tx.query('delete from seat_blocks sb using trips t where t.id = sb.trip_id and t.bus_id = $1 and t.departs_at > now() and not (sb.seat_id = any($2))', [busId, ids]);
      await tx.query('insert into seat_inventory (trip_id, seat_id) select t.id, x from trips t, unnest($2::text[]) x where t.bus_id = $1 and t.departs_at > now() on conflict do nothing', [busId, ids]);
      const bus = await one(tx, 'update buses set reg_no = $2, name = $3, layout = $4, fixtures = $5, amenities = $6 where id = $1 returning *', [busId, b.regNo, b.name, JSON.stringify(b.layout), JSON.stringify(b.fixtures), b.amenities]);
      await audit(tx, req.user.op, req.user.sub, 'bus.updated', { busId, seats: ids.length });
      return bus;
    });
  });

  app.get('/api/stops', staff, async req => (await db.query('select * from stops where operator_id = $1 order by city, name', [req.user.op])).rows);
  app.post('/api/stops', setup, async req => {
    const s = stopSchema.parse(req.body);
    return one(db, 'insert into stops (operator_id, name, city) values ($1, $2, $3) returning *', [req.user.op, s.name, s.city]);
  });

  app.get('/api/routes', sellers, async req =>
    (await db.query(
      `select r.id, r.name, r.bus_id, json_agg(json_build_object('seq', rs.seq, 'stopId', s.id, 'name', s.name, 'city', s.city, 'offsetMin', rs.offset_min) order by rs.seq) as stops
         from routes r join route_stops rs on rs.route_id = r.id join stops s on s.id = rs.stop_id
        where r.operator_id = $1 group by r.id order by r.id`,
      [req.user.op],
    )).rows,
  );
  app.post('/api/routes', setup, async req => {
    const r = routeSchema.parse(req.body);
    return db.tx(async tx => {
      if (r.busId !== undefined) await owned(tx, 'buses', r.busId, req.user.op);
      const stops: { stopId: number; offsetMin: number }[] = [];
      for (const s of r.stops) {
        if ('stopId' in s) {
          stops.push(s);
          continue;
        }
        const found = await one<{ id: number }>(tx, 'select id from stops where operator_id = $1 and lower(city) = lower($2) and lower(name) = lower($3) order by id limit 1', [req.user.op, s.city, s.name]);
        const id = found?.id ?? (await one<{ id: number }>(tx, 'insert into stops (operator_id, name, city) values ($1, $2, $3) returning id', [req.user.op, s.name, s.city]))!.id;
        stops.push({ stopId: id, offsetMin: s.offsetMin });
      }
      const ids = new Set(stops.map(s => s.stopId));
      if (ids.size !== stops.length) fail(400, 'A stop can appear only once on a route');
      const valid = await one<{ n: number }>(tx, 'select count(*)::int as n from stops where operator_id = $1 and id = any($2)', [req.user.op, [...ids]]);
      if (valid!.n !== ids.size) fail(400, 'Unknown stop');
      const route = (await one<{ id: number }>(tx, 'insert into routes (operator_id, name, bus_id) values ($1, $2, $3) returning id', [req.user.op, r.name, r.busId ?? null]))!;
      await tx.query(
        `insert into route_stops (route_id, seq, stop_id, offset_min)
         select $1, ord - 1, (s->>'stopId')::int, (s->>'offsetMin')::int from jsonb_array_elements($2::jsonb) with ordinality as t(s, ord)`,
        [route.id, JSON.stringify(stops)],
      );
      return { id: route.id, name: r.name };
    });
  });

  app.put<{ Params: { id: string } }>('/api/routes/:id/fares', setup, async req => {
    const routeId = Number(req.params.id);
    const { fares } = faresSchema.parse(req.body);
    return db.tx(async tx => {
      await owned(tx, 'routes', routeId, req.user.op);
      const stops = (await one<{ n: number }>(tx, 'select count(*)::int as n from route_stops where route_id = $1', [routeId]))!.n;
      if (fares.some(f => f.fromSeq >= f.toSeq || f.toSeq >= stops)) fail(400, 'Fare stops must follow route order');
      await tx.query('delete from fares where route_id = $1', [routeId]);
      await tx.query(
        `insert into fares (route_id, from_seq, to_seq, seat_type, amount_paise)
         select $1, f."fromSeq", f."toSeq", f."seatType", f."amountPaise"
           from jsonb_to_recordset($2::jsonb) as f("fromSeq" int, "toSeq" int, "seatType" text, "amountPaise" int)`,
        [routeId, JSON.stringify(fares)],
      );
      await audit(tx, req.user.op, req.user.sub, 'fares.replaced', { routeId, fares });
      return { routeId, count: fares.length };
    });
  });

  app.get<{ Params: { id: string } }>('/api/routes/:id/fares', setup, async req => {
    const routeId = Number(req.params.id);
    await owned(db, 'routes', routeId, req.user.op);
    return (await db.query(
      `select from_seq as "fromSeq", to_seq as "toSeq", seat_type as "seatType", amount_paise as "amountPaise" from fares where route_id = $1 order by from_seq, to_seq`,
      [routeId],
    )).rows;
  });

  app.get('/api/setup/status', staff, async req =>
    one(
      db,
      `select (select count(*)::int from buses where operator_id = $1) as buses,
         (select count(*)::int from stops where operator_id = $1) as stops,
         (select count(*)::int from routes where operator_id = $1) as routes,
         (select count(*)::int from fares f join routes r on r.id = f.route_id where r.operator_id = $1) as fares,
         (select count(*)::int from schedules where operator_id = $1) as schedules`,
      [req.user.op],
    ),
  );

  app.get('/api/schedules', setup, async req =>
    (await db.query(
      `select s.id, s.route_id, s.bus_id, to_char(s.depart_time, 'HH24:MI') as depart_time, s.days, s.active, r.name as route, b.name as bus, b.reg_no,
              min(t.travel_date)::text as first_trip, max(t.travel_date)::text as last_trip, count(t.id)::int as trips
         from schedules s join routes r on r.id = s.route_id join buses b on b.id = s.bus_id
         left join trips t on t.schedule_id = s.id
        where s.operator_id = $1 group by s.id, r.name, b.name, b.reg_no order by s.depart_time`,
      [req.user.op],
    )).rows,
  );

  app.post('/api/schedules', setup, async req => {
    const s = scheduleSchema.parse(req.body);
    await owned(db, 'routes', s.routeId, req.user.op);
    await owned(db, 'buses', s.busId, req.user.op);
    return one(db, 'insert into schedules (operator_id, route_id, bus_id, depart_time, days) values ($1, $2, $3, $4, $5) returning *', [req.user.op, s.routeId, s.busId, s.departTime, s.days]);
  });

  app.post<{ Params: { id: string } }>('/api/schedules/:id/trips', setup, async req => {
    const r = dateRange.parse(req.body);
    return generateTrips(db, req.user.op, Number(req.params.id), r.from, r.to);
  });

  app.get<{ Querystring: { date?: string } }>('/api/trips', sellers, async req => {
    const date = z.iso.date().parse(req.query.date);
    return (await db.query(
      `select t.id, t.travel_date, t.departs_at, t.status, r.id as route_id, r.name as route, b.reg_no, b.name as bus,
              (select count(*)::int from seat_inventory si where si.trip_id = t.id) as seats,
              (select count(*)::int from booking_seats bs join bookings bk on bk.id = bs.booking_id where bk.trip_id = t.id and bs.status = 'confirmed') as sold
         from trips t join routes r on r.id = t.route_id join buses b on b.id = t.bus_id
        where t.operator_id = $1 and t.travel_date = $2 order by t.departs_at`,
      [req.user.op, date],
    )).rows;
  });

  app.get<{ Querystring: { date?: string } }>('/api/dashboard', staff, async req => {
    const args = [req.user.op, z.iso.date().parse(req.query.date)];
    const ofDay = `from trips t where t.operator_id = $1 and t.travel_date = $2 and t.status <> 'cancelled'`;
    const [trips, byType, byChannel] = await Promise.all([
      db.query(`select count(*)::int as n ${ofDay}`, args),
      db.query(
        `with seat as (
           select s->>'type' as seat_type,
                  exists (select 1 from booking_seats bs join bookings bk on bk.id = bs.booking_id where bk.trip_id = t.id and bs.seat_id = s->>'id' and bs.status = 'confirmed') as sold,
                  exists (select 1 from seat_blocks sb where sb.trip_id = t.id and sb.seat_id = s->>'id' and (sb.release_at is null or sb.release_at > now())) as blocked,
                  exists (select 1 from hold_seats hs join holds h on h.id = hs.hold_id where hs.trip_id = t.id and hs.seat_id = s->>'id' and h.expires_at > now()) as held
             from trips t join buses b on b.id = t.bus_id, jsonb_array_elements(b.layout) s
            where t.operator_id = $1 and t.travel_date = $2 and t.status <> 'cancelled')
         select seat_type, count(*)::int as seats, count(*) filter (where sold)::int as sold,
                count(*) filter (where not sold and blocked)::int as blocked,
                count(*) filter (where not sold and not blocked and held)::int as held
           from seat group by seat_type order by seat_type`,
        args,
      ),
      db.query(
        `select bk.channel, count(*)::int as seats, sum(bs.fare_paise)::int as revenue_paise
           from booking_seats bs join bookings bk on bk.id = bs.booking_id join trips t on t.id = bk.trip_id
          where t.operator_id = $1 and t.travel_date = $2 and bs.status = 'confirmed'
          group by bk.channel order by seats desc`,
        args,
      ),
    ]);
    return { trips: trips.rows[0].n, byType: byType.rows, byChannel: byChannel.rows };
  });
}
