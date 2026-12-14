import { randomInt } from 'node:crypto';
import { type Db, one, audit } from './db.js';
import { fail } from './errors.js';

export const HOLD_MINUTES = 10;

export type Seat = { id: string; deck: string; row: number; col: number; type: string; ladies?: boolean };

const legMask = (from: string, to: string) => `(((1::bigint << (${to}::int - ${from}::int)) - 1) << ${from}::int)`;

async function loadTrip(db: Db, operatorId: number, tripId: number) {
  const trip = await one<{ id: number; route_id: number; layout: Seat[]; fixtures: unknown[]; stops: number; departs_at: Date; status: string }>(
    db,
    `select t.id, t.route_id, b.layout, b.fixtures, t.departs_at, t.status,
            (select count(*)::int from route_stops rs where rs.route_id = t.route_id) as stops
       from trips t join buses b on b.id = t.bus_id
      where t.id = $1 and t.operator_id = $2`,
    [tripId, operatorId],
  );
  return trip ?? fail(404, 'Trip not found');
}

function checkSegment(stops: number, fromSeq: number, toSeq: number) {
  if (!(fromSeq >= 0 && fromSeq < toSeq && toSeq < stops)) fail(400, 'Invalid boarding and drop stops');
  if (stops > 63) fail(400, 'Routes are limited to 63 stops');
}

export type Block = { channel: string | null; live: boolean };

// A block stops every channel except the one it reserves the seat for; 'ota' reserves for all OTAs.
export const blockStops = (b: Block | undefined, channel: string) =>
  !!b && b.live && (b.channel === null || !(b.channel === channel || (b.channel === 'ota' && channel.startsWith('ota:'))));

export const rowSpan = (s: Pick<Seat, 'type'>) => (s.type === 'sleeper' ? 2 : 1);

export const neighbours = (layout: Seat[], seat: Seat) =>
  layout.filter(s => s.deck === seat.deck && Math.abs(s.col - seat.col) === 1 && s.row < seat.row + rowSpan(seat) && seat.row < s.row + rowSpan(s));

type BlockRow = { seat_id: string; channel: string | null; reason: string | null; release_at: Date | null; live: boolean };
const blocksFor = (db: Db, tripId: number) =>
  db.query<BlockRow>('select seat_id, channel, reason, release_at, release_at is null or release_at > now() as live from seat_blocks where trip_id = $1', [tripId]);

export async function seatMap(db: Db, operatorId: number, tripId: number, fromSeq: number, toSeq: number, opts: { channel: string; detail?: boolean }) {
  const trip = await loadTrip(db, operatorId, tripId);
  checkSegment(trip.stops, fromSeq, toSeq);
  const { rows } = await db.query<{ seat_id: string; booked: boolean; held: boolean }>(
    `select si.seat_id,
            (si.booked & ${legMask('$2', '$3')}) <> 0 as booked,
            exists (select 1 from hold_seats hs join holds h on h.id = hs.hold_id
                     where hs.trip_id = si.trip_id and hs.seat_id = si.seat_id
                       and h.expires_at > now() and (hs.mask & ${legMask('$2', '$3')}) <> 0) as held
       from seat_inventory si where si.trip_id = $1`,
    [tripId, fromSeq, toSeq],
  );
  const tickets = (await db.query<{
    seat_id: string; gender: string; passenger_name: string; age: number; boarded_at: Date | null; pnr: string; contact_phone: string;
    channel: string; created_at: Date; booked_by: string | null; boarding: string; drop: string;
  }>(
    `select bs.seat_id, bs.gender, bs.passenger_name, bs.age, bs.boarded_at, b.pnr, b.contact_phone, b.channel, b.created_at,
            u.name as booked_by, fs.name as boarding, ts.name as drop
       from booking_seats bs join bookings b on b.id = bs.booking_id join trips t on t.id = b.trip_id
       left join users u on u.id = b.booked_by
       join route_stops f on f.route_id = t.route_id and f.seq = b.from_seq join stops fs on fs.id = f.stop_id
       join route_stops d on d.route_id = t.route_id and d.seq = b.to_seq join stops ts on ts.id = d.stop_id
      where b.trip_id = $1 and bs.status = 'confirmed' and (bs.mask & ${legMask('$2', '$3')}) <> 0
      order by b.from_seq`,
    [tripId, fromSeq, toSeq],
  )).rows;
  const blocks = new Map((await blocksFor(db, tripId)).rows.map(b => [b.seat_id, b]));
  const fares = await faresFor(db, trip.route_id, fromSeq, toSeq);
  const state = new Map(rows.map(r => [r.seat_id, r.booked ? 'booked' : r.held ? 'held' : 'available']));
  const genders = new Map<string, string>();
  for (const t of tickets) if (genders.get(t.seat_id) !== 'F') genders.set(t.seat_id, t.gender);

  return {
    tripId,
    departsAt: trip.departs_at,
    status: trip.status,
    fixtures: trip.fixtures,
    seats: trip.layout.map(s => {
      const block = blocks.get(s.id);
      const base = state.get(s.id) ?? 'unavailable';
      const seatState = base === 'available' && blockStops(block, opts.channel) ? 'blocked' : base;
      const ownQuota = block?.live && block.channel !== null && !blockStops(block, opts.channel) ? block.channel : null;
      return {
        ...s,
        state: seatState,
        farePaise: fares.get(s.type) ?? null,
        bookedGender: genders.get(s.id) ?? null,
        ladiesOnly: seatState === 'available' && (!!s.ladies || neighbours(trip.layout, s).some(n => genders.get(n.id) === 'F')),
        quota: ownQuota,
        ...(opts.detail
          ? {
              block: block?.live ? { channel: block.channel, reason: block.reason, releaseAt: block.release_at } : null,
              tickets: tickets.filter(t => t.seat_id === s.id).map(t => ({
                pnr: t.pnr, name: t.passenger_name, age: t.age, gender: t.gender, phone: t.contact_phone, channel: t.channel,
                bookedBy: t.booked_by, bookedAt: t.created_at, boarding: t.boarding, drop: t.drop, boardedAt: t.boarded_at,
              })),
            }
          : {}),
      };
    }),
  };
}

async function faresFor(db: Db, routeId: number, fromSeq: number, toSeq: number) {
  const { rows } = await db.query<{ seat_type: string; amount_paise: number }>(
    'select seat_type, amount_paise from fares where route_id = $1 and from_seq = $2 and to_seq = $3',
    [routeId, fromSeq, toSeq],
  );
  return new Map(rows.map(r => [r.seat_type, r.amount_paise]));
}

export type HoldRequest = { tripId: number; fromSeq: number; toSeq: number; seatIds: string[]; channel: string };

export async function holdSeats(db: Db, operatorId: number, req: HoldRequest) {
  const seatIds = [...new Set(req.seatIds)].sort();
  if (!seatIds.length) fail(400, 'Select at least one seat');
  return db.tx(async tx => {
    const trip = await loadTrip(tx, operatorId, req.tripId);
    if (trip.status !== 'scheduled') fail(409, 'Trip is not open for booking');
    checkSegment(trip.stops, req.fromSeq, req.toSeq);

    const locked = await tx.query<{ seat_id: string; taken: boolean }>(
      `select seat_id, (booked & ${legMask('$3', '$4')}) <> 0 as taken
         from seat_inventory where trip_id = $1 and seat_id = any($2) order by seat_id for update`,
      [req.tripId, seatIds, req.fromSeq, req.toSeq],
    );
    if (locked.rows.length !== seatIds.length) fail(400, 'Unknown seat');
    const held = await tx.query(
      `select 1 from hold_seats hs join holds h on h.id = hs.hold_id
        where hs.trip_id = $1 and hs.seat_id = any($2) and h.expires_at > now()
          and (hs.mask & ${legMask('$3', '$4')}) <> 0 limit 1`,
      [req.tripId, seatIds, req.fromSeq, req.toSeq],
    );
    if (locked.rows.some(r => r.taken) || held.rows.length) fail(409, 'One or more seats are no longer available');
    const blocks = (await tx.query<BlockRow>(
      'select seat_id, channel, reason, release_at, release_at is null or release_at > now() as live from seat_blocks where trip_id = $1 and seat_id = any($2)',
      [req.tripId, seatIds],
    )).rows;
    if (blocks.some(b => blockStops(b, req.channel))) fail(409, 'One or more seats are blocked or reserved for another channel');

    const fares = await faresFor(tx, trip.route_id, req.fromSeq, req.toSeq);
    const types = new Map(trip.layout.map(s => [s.id, s.type]));
    const priced = seatIds.map(id => {
      const type = types.get(id) ?? fail(400, `Seat ${id} is not in the layout`);
      return { id, type, fare: fares.get(type) ?? fail(400, `No fare set for ${type} on this segment`) };
    });
    const amount = priced.reduce((sum, s) => sum + s.fare, 0);

    const hold = (await one<{ id: string; expires_at: Date }>(
      tx,
      `insert into holds (operator_id, trip_id, from_seq, to_seq, channel, amount_paise, expires_at)
       values ($1, $2, $3, $4, $5, $6, now() + make_interval(mins => $7)) returning id, expires_at`,
      [operatorId, req.tripId, req.fromSeq, req.toSeq, req.channel, amount, HOLD_MINUTES],
    ))!;
    for (const s of priced) {
      await tx.query(
        `insert into hold_seats (hold_id, trip_id, seat_id, seat_type, fare_paise, mask)
         values ($1, $2, $3, $4, $5, ${legMask('$6', '$7')})`,
        [hold.id, req.tripId, s.id, s.type, s.fare, req.fromSeq, req.toSeq],
      );
    }
    return { holdId: hold.id, expiresAt: hold.expires_at, amountPaise: amount, seats: priced };
  });
}

export type Passenger = { seatId: string; name: string; age: number; gender: 'M' | 'F' | 'O' };
export type ConfirmRequest = { holdId: string; contactPhone: string; passengers: Passenger[]; userId?: number | null; externalRef?: string | null };

const PNR_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const newPnr = () => Array.from({ length: 8 }, () => PNR_ALPHABET[randomInt(PNR_ALPHABET.length)]).join('');

export async function confirmHold(db: Db, operatorId: number, req: ConfirmRequest) {
  return db.tx(async tx => {
    const hold = await one<{ id: string; trip_id: number; from_seq: number; to_seq: number; channel: string; amount_paise: number; live: boolean }>(
      tx,
      'select *, expires_at > now() as live from holds where id = $1 and operator_id = $2 for update',
      [req.holdId, operatorId],
    );
    if (!hold || !hold.live) fail(410, 'Seat hold has expired');

    const seats = (await tx.query<{ seat_id: string; fare_paise: number }>(
      'select seat_id, fare_paise from hold_seats where hold_id = $1 order by seat_id',
      [hold!.id],
    )).rows;
    const bySeat = new Map(req.passengers.map(p => [p.seatId, p]));
    if (bySeat.size !== seats.length || seats.some(s => !bySeat.has(s.seat_id))) fail(400, 'Give one passenger for each held seat');

    const trip = await loadTrip(tx, operatorId, hold!.trip_id);
    const layout = new Map(trip.layout.map(s => [s.id, s]));
    for (const p of req.passengers) if (layout.get(p.seatId)?.ladies && p.gender !== 'F') fail(400, `Seat ${p.seatId} is reserved for women`);
    const heldIds = new Set(seats.map(s => s.seat_id));
    const beside = new Map(req.passengers.map(p => [p.seatId, neighbours(trip.layout, layout.get(p.seatId)!).map(n => n.id).filter(id => !heldIds.has(id))]));
    const nearby = [...new Set([...beside.values()].flat())];
    await tx.query('select 1 from seat_inventory where trip_id = $1 and seat_id = any($2) order by seat_id for update', [hold!.trip_id, [...heldIds, ...nearby].sort()]);
    const women = new Set((await tx.query<{ seat_id: string }>(
      `select bs.seat_id from booking_seats bs join bookings b on b.id = bs.booking_id
        where b.trip_id = $1 and bs.status = 'confirmed' and bs.gender = 'F' and bs.seat_id = any($2) and (bs.mask & ${legMask('$3', '$4')}) <> 0`,
      [hold!.trip_id, nearby, hold!.from_seq, hold!.to_seq],
    )).rows.map(r => r.seat_id));
    const clash = req.passengers.find(p => p.gender === 'M' && beside.get(p.seatId)!.some(id => women.has(id)));
    if (clash) fail(400, `Seat ${clash.seatId} is next to a woman passenger, so only a woman can book it`);

    const updated = await tx.query(
      `update seat_inventory si set booked = si.booked | hs.mask
         from hold_seats hs
        where hs.hold_id = $1 and si.trip_id = hs.trip_id and si.seat_id = hs.seat_id and (si.booked & hs.mask) = 0`,
      [hold!.id],
    );
    if (updated.rowCount !== seats.length) fail(409, 'One or more seats are no longer available');

    const booking = (await one<{ id: number; pnr: string }>(
      tx,
      `insert into bookings (pnr, operator_id, trip_id, from_seq, to_seq, channel, external_ref, booked_by, contact_phone, total_paise)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) returning id, pnr`,
      [newPnr(), operatorId, hold!.trip_id, hold!.from_seq, hold!.to_seq, hold!.channel, req.externalRef ?? null, req.userId ?? null, req.contactPhone, hold!.amount_paise],
    ))!;
    await tx.query(
      `insert into booking_seats (booking_id, seat_id, passenger_name, age, gender, fare_paise, mask)
       select $1, hs.seat_id, p.name, p.age, p.gender, hs.fare_paise, hs.mask
         from hold_seats hs join jsonb_to_recordset($3::jsonb) as p("seatId" text, name text, age int, gender text) on p."seatId" = hs.seat_id
        where hs.hold_id = $2`,
      [booking.id, hold!.id, JSON.stringify(req.passengers)],
    );
    await tx.query('delete from holds where id = $1', [hold!.id]);
    await tx.query('insert into sync_events (operator_id, trip_id) values ($1, $2)', [operatorId, hold!.trip_id]);
    await audit(tx, operatorId, req.userId ?? null, 'booking.confirmed', { pnr: booking.pnr, holdId: hold!.id });
    return { pnr: booking.pnr, tripId: hold!.trip_id, totalPaise: hold!.amount_paise, seats: seats.map(s => s.seat_id) };
  });
}

type Policy = { hoursBefore: number; refundPct: number }[];

export function refundPercent(policy: Policy, hoursLeft: number) {
  return [...policy].sort((a, b) => b.hoursBefore - a.hoursBefore).find(p => hoursLeft >= p.hoursBefore)?.refundPct ?? 0;
}

export async function cancelBooking(db: Db, operatorId: number, pnr: string, seatIds: string[] | undefined, userId: number | null, quoteOnly = false) {
  return db.tx(async tx => {
    const booking = await one<{ id: number; trip_id: number; status: string; boards_at: Date; cancel_policy: Policy }>(
      tx,
      `select b.id, b.trip_id, b.status, o.cancel_policy,
              t.departs_at + make_interval(mins => rs.offset_min) as boards_at
         from bookings b
         join operators o on o.id = b.operator_id
         join trips t on t.id = b.trip_id
         join route_stops rs on rs.route_id = t.route_id and rs.seq = b.from_seq
        where b.pnr = $1 and b.operator_id = $2 for update of b`,
      [pnr, operatorId],
    );
    if (!booking) fail(404, 'Booking not found');
    if (booking!.status === 'cancelled') fail(409, 'Booking is already cancelled');

    const seats = (await tx.query<{ seat_id: string; fare_paise: number; boarded: boolean }>(
      `select seat_id, fare_paise, boarded_at is not null as boarded from booking_seats
        where booking_id = $1 and status = 'confirmed' and ($2::text[] is null or seat_id = any($2))`,
      [booking!.id, seatIds ?? null],
    )).rows;
    if (!seats.length || (seatIds && seats.length !== new Set(seatIds).size)) fail(400, 'Seat is not part of this booking');
    const boarded = seats.filter(s => s.boarded).map(s => s.seat_id);
    if (boarded.length) fail(409, `Seat ${boarded.join(', ')} has already boarded and cannot be cancelled`);

    const hoursLeft = (new Date(booking!.boards_at).getTime() - Date.now()) / 3_600_000;
    const pct = refundPercent(booking!.cancel_policy, hoursLeft);
    const refund = seats.reduce((sum, s) => sum + Math.floor((s.fare_paise * pct) / 100), 0);
    const ids = seats.map(s => s.seat_id);
    if (quoteOnly) return { pnr, cancelledSeats: ids, refundPercent: pct, refundPaise: refund };

    await tx.query(
      `update seat_inventory si set booked = si.booked & ~bs.mask
         from booking_seats bs
        where bs.booking_id = $1 and bs.seat_id = any($2) and si.trip_id = $3 and si.seat_id = bs.seat_id`,
      [booking!.id, ids, booking!.trip_id],
    );
    await tx.query(`update booking_seats set status = 'cancelled' where booking_id = $1 and seat_id = any($2)`, [booking!.id, ids]);
    await tx.query(
      `update bookings set refund_paise = refund_paise + $2,
              status = case when exists (select 1 from booking_seats where booking_id = $1 and status = 'confirmed') then 'confirmed' else 'cancelled' end
        where id = $1`,
      [booking!.id, refund],
    );
    await tx.query('insert into sync_events (operator_id, trip_id) values ($1, $2)', [operatorId, booking!.trip_id]);
    await audit(tx, operatorId, userId, 'booking.cancelled', { pnr, seats: ids, refundPaise: refund });
    return { pnr, cancelledSeats: ids, refundPercent: pct, refundPaise: refund };
  });
}

export function releaseExpiredHolds(db: Db) {
  return db.query("delete from holds where expires_at < now() - interval '1 minute'");
}
