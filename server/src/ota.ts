import { createHash, createHmac, randomBytes } from 'node:crypto';
import { z } from 'zod';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { type Db, one, audit } from './db.js';
import { fail } from './errors.js';
import { seatMap, holdSeats, confirmHold, cancelBooking, blockStops } from './ledger.js';
import { holdSchema, confirmSchema, segment, bookingDetail } from './bookings.js';

export type TripSnapshot = {
  tripId: number;
  departsAt: Date;
  status: string;
  stops: { seq: number; stopId: number; name: string; offsetMin: number }[];
  fares: { fromSeq: number; toSeq: number; seatType: string; amountPaise: number }[];
  seats: { id: string; type: string; deck: string; row: number; col: number; blockedLegs: number[] }[];
};

export interface OtaConnector {
  pushAvailability(snapshot: TripSnapshot): Promise<void>;
}

type Channel = { id: number; operator_id: number; provider: string; config: Record<string, string> };

export const connectors: Record<string, (config: Record<string, string>) => OtaConnector> = {
  log: () => ({
    async pushAvailability(s) {
      console.info(`[ota:log] trip ${s.tripId}: ${s.seats.filter(x => x.blockedLegs.length).length}/${s.seats.length} seats blocked on some leg`);
    },
  }),
  webhook: config => ({
    async pushAvailability(s) {
      const body = JSON.stringify({ type: 'availability', data: s });
      const res = await fetch(config.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-signature': createHmac('sha256', config.secret).update(body).digest('hex') },
        body,
      });
      if (!res.ok) throw new Error(`OTA responded ${res.status}`);
    },
  }),
};

export async function snapshot(db: Db, tripId: number, channel = 'ota'): Promise<TripSnapshot> {
  const trip = (await one<any>(
    db,
    `select t.id, t.departs_at, t.status, t.route_id, b.layout,
            (select json_agg(json_build_object('seq', rs.seq, 'stopId', s.id, 'name', s.name, 'offsetMin', rs.offset_min) order by rs.seq)
               from route_stops rs join stops s on s.id = rs.stop_id where rs.route_id = t.route_id) as stops,
            (select coalesce(json_agg(json_build_object('fromSeq', f.from_seq, 'toSeq', f.to_seq, 'seatType', f.seat_type, 'amountPaise', f.amount_paise)), '[]')
               from fares f where f.route_id = t.route_id) as fares
       from trips t join buses b on b.id = t.bus_id where t.id = $1`,
    [tripId],
  ))!;
  const { rows } = await db.query<{ seat_id: string; blocked: number[] }>(
    `select si.seat_id,
            array(select g from generate_series(0, $2 - 2) g
                   where ((si.booked | coalesce((select bit_or(hs.mask) from hold_seats hs join holds h on h.id = hs.hold_id
                                                  where hs.trip_id = si.trip_id and hs.seat_id = si.seat_id and h.expires_at > now()), 0)) >> g) & 1 = 1) as blocked
       from seat_inventory si where si.trip_id = $1`,
    [tripId, trip.stops.length],
  );
  const allLegs = Array.from({ length: trip.stops.length - 1 }, (_, g) => g);
  const blocks = (await db.query<{ seat_id: string; channel: string | null; live: boolean }>(
    'select seat_id, channel, release_at is null or release_at > now() as live from seat_blocks where trip_id = $1',
    [tripId],
  )).rows;
  const blocked = new Map(rows.map(r => [r.seat_id, r.blocked]));
  for (const b of blocks) if (blockStops(b, channel)) blocked.set(b.seat_id, allLegs);
  return {
    tripId,
    departsAt: trip.departs_at,
    status: trip.status,
    stops: trip.stops,
    fares: trip.fares,
    seats: trip.layout.map((s: any) => ({ id: s.id, type: s.type, deck: s.deck, row: s.row, col: s.col, blockedLegs: blocked.get(s.id) ?? [] })),
  };
}

const MAX_ATTEMPTS = 10;

export async function processSyncEvents(db: Db, registry = connectors) {
  const { rows: events } = await db.query<{ id: string; operator_id: number; trip_id: number }>(
    `update sync_events set attempts = attempts + 1
      where id in (select id from sync_events where processed_at is null and attempts < $1 order by id limit 50 for update skip locked)
      returning id::text, operator_id, trip_id`,
    [MAX_ATTEMPTS],
  );
  const trips = new Map(events.map(e => [e.trip_id, e.operator_id]));
  for (const [tripId, operatorId] of trips) {
    const channels = (await db.query<Channel>('select id, operator_id, provider, config from ota_channels where operator_id = $1 and active', [operatorId])).rows;
    try {
      await Promise.all(channels.map(async c => (registry[c.provider] ?? fail(500, `No connector for ${c.provider}`))(c.config).pushAvailability(await snapshot(db, tripId, `ota:${c.provider}`))));
      await db.query('update sync_events set processed_at = now() where trip_id = $1 and id = any($2::bigint[])', [tripId, events.filter(e => e.trip_id === tripId).map(e => e.id)]);
    } catch (e) {
      console.error(`[ota] sync failed for trip ${tripId}:`, e);
    }
  }
  return events.length;
}

const channelSchema = z.object({ provider: z.string().refine(p => p in connectors, 'Unknown connector'), config: z.record(z.string(), z.string()).default({}) });
const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

async function channelFor(db: Db, req: FastifyRequest) {
  const key = String(req.headers['x-api-key'] ?? '');
  return (
    (await one<Channel>(db, 'select id, operator_id, provider, config from ota_channels where api_key_hash = $1 and active', [sha256(key)])) ??
    fail(401, 'Invalid API key')
  );
}

export async function createChannel(db: Db, operatorId: number, provider: string, config: object) {
  const apiKey = `bo_${randomBytes(24).toString('base64url')}`;
  const row = await one<{ id: number }>(
    db,
    'insert into ota_channels (operator_id, provider, api_key_hash, config) values ($1, $2, $3, $4) returning id',
    [operatorId, provider, sha256(apiKey), JSON.stringify(config)],
  );
  return { id: row!.id, apiKey };
}

export function register(app: FastifyInstance, db: Db) {
  app.get('/api/ota-channels', { preHandler: app.requireRole('owner') }, async req => ({
    providers: Object.keys(connectors),
    channels: (await db.query('select id, provider, active from ota_channels where operator_id = $1 order by id', [req.user.op])).rows,
  }));

  app.post('/api/ota-channels', { preHandler: app.requireRole('owner') }, async req => {
    if (!req.user.via) fail(403, 'The BusOps team connects OTAs for you');
    const body = channelSchema.parse(req.body);
    const channel = await createChannel(db, req.user.op, body.provider, body.config);
    await audit(db, req.user.op, req.user.sub, 'ota.channel_created', { id: channel.id, provider: body.provider });
    return { ...channel, provider: body.provider };
  });

  const limit = { config: { rateLimit: { max: 300, timeWindow: '1 minute' } } };

  app.get<{ Querystring: unknown }>('/ota/v1/trips', limit, async req => {
    const ch = await channelFor(db, req);
    const date = z.iso.date().parse((req.query as any)?.date);
    const { rows } = await db.query<{ id: number }>(`select id from trips where operator_id = $1 and travel_date = $2 and status = 'scheduled' order by departs_at`, [ch.operator_id, date]);
    return Promise.all(rows.map(r => snapshot(db, r.id, `ota:${ch.provider}`)));
  });

  app.get<{ Params: { id: string }; Querystring: unknown }>('/ota/v1/trips/:id/seats', limit, async req => {
    const ch = await channelFor(db, req);
    const s = segment.parse(req.query);
    return seatMap(db, ch.operator_id, Number(req.params.id), s.from, s.to, { channel: `ota:${ch.provider}` });
  });

  app.post('/ota/v1/holds', limit, async req => {
    const ch = await channelFor(db, req);
    return holdSeats(db, ch.operator_id, { ...holdSchema.parse(req.body), channel: `ota:${ch.provider}` });
  });

  app.get('/ota/v1/stops', limit, async req => {
    const ch = await channelFor(db, req);
    return (await db.query('select id, name, city from stops where operator_id = $1 order by city, name', [ch.operator_id])).rows;
  });

  app.delete<{ Params: { id: string } }>('/ota/v1/holds/:id', limit, async req => {
    const ch = await channelFor(db, req);
    const hold = await one<{ trip_id: number }>(db, 'delete from holds where id = $1 and operator_id = $2 and channel = $3 returning trip_id', [z.uuid().parse(req.params.id), ch.operator_id, `ota:${ch.provider}`]);
    if (!hold) fail(404, 'Hold not found');
    await db.query('insert into sync_events (operator_id, trip_id) values ($1, $2)', [ch.operator_id, hold!.trip_id]);
    return { released: true };
  });

  app.post('/ota/v1/bookings', limit, async req => {
    const ch = await channelFor(db, req);
    const body = confirmSchema.extend({ externalRef: z.string().min(1) }).parse(req.body);
    return confirmHold(db, ch.operator_id, body);
  });

  app.get<{ Params: { pnr: string } }>('/ota/v1/bookings/:pnr', limit, async req => {
    const ch = await channelFor(db, req);
    return bookingDetail(db, ch.operator_id, req.params.pnr);
  });

  app.post<{ Params: { pnr: string } }>('/ota/v1/bookings/:pnr/cancel', limit, cancel);
  app.post<{ Params: { pnr: string } }>('/ota/v1/bookings/:pnr/cancel/quote', limit, cancel);

  async function cancel(req: FastifyRequest<{ Params: { pnr: string } }>) {
    const ch = await channelFor(db, req);
    const owned = await one(db, 'select 1 from bookings where pnr = $1 and operator_id = $2 and channel = $3', [req.params.pnr, ch.operator_id, `ota:${ch.provider}`]);
    if (!owned) fail(404, 'Booking not found');
    const seatIds = z.object({ seatIds: z.array(z.string()).min(1).optional() }).parse(req.body ?? {}).seatIds;
    return cancelBooking(db, ch.operator_id, req.params.pnr, seatIds, null, req.url.endsWith('/quote'));
  }
}
