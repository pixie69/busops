import { createHmac } from 'node:crypto';
import { beforeAll, afterAll, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { connect, one, type Db } from '../src/db.js';
import { buildApp } from '../src/app.js';
import { seedOperator, seedPlatform } from '../src/seed.js';
import { gatewayFromEnv, hmacMatches, type PaymentGateway } from '../src/payments.js';
import { processSyncEvents, snapshot, type TripSnapshot } from '../src/ota.js';
import { neighbours, refundPercent } from '../src/ledger.js';
import { codeSendersFromEnv } from '../src/auth.js';

const WEBHOOK_SECRET = 'test-secret';
let db: Db;
let app: FastifyInstance;
const sent: Record<string, string> = {};
let tripId: number;
let clerk: string;
const passenger = (seatId: string) => ({ seatId, name: `Passenger ${seatId}`, age: 30, gender: 'F' as const });

const tokens = new Map<string, Promise<string>>();
const login = (operatorCode: string, phone: string) => {
  const key = `${operatorCode}:${phone}`;
  if (!tokens.has(key)) tokens.set(key, signIn(operatorCode, phone));
  return tokens.get(key)!;
};

async function signIn(operatorCode: string, phone: string) {
  await app.inject({ method: 'POST', url: '/api/auth/otp', payload: { operatorCode, phone } });
  const code = sent[phone].slice(0, 6);
  const res = await app.inject({ method: 'POST', url: '/api/auth/verify', payload: { operatorCode, phone, code } });
  return res.json().token as string;
}

const call = (token: string, method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, payload?: object) =>
  app.inject({ method, url, payload, headers: { authorization: `Bearer ${token}` } });

const hold = (token: string, seatIds: string[], fromSeq = 0, toSeq = 3) => call(token, 'POST', '/api/holds', { tripId, fromSeq, toSeq, seatIds });

const testGateway = (secret: string): PaymentGateway => ({
  name: 'test',
  publicKey: 'test',
  createOrder: async () => `order_${Math.random().toString(36).slice(2)}`,
  verifySignature: (body, signature) => hmacMatches(secret, body, signature),
  paidOrderId: event => (event?.event === 'order.paid' ? event.orderId ?? null : null),
});

const addStaff = (operatorId: number) =>
  db.query(
    `with staff as (insert into users (operator_id, phone, name, role) values ($1, '9000000002', 'Counter Clerk', 'clerk'), ($1, '9000000003', 'Conductor', 'crew'), ($1, '9000000004', 'Ticket Point', 'agent') returning id, role)
     insert into agent_accounts (user_id, operator_id, commission_bp) select id, $1, 1000 from staff where role = 'agent'`,
    [operatorId],
  );

beforeAll(async () => {
  db = await connect(undefined, undefined);
  app = await buildApp(db, { sms: { send: async (phone, msg) => void (sent[phone] = msg) }, gateway: testGateway(WEBHOOK_SECRET) });
  const demo = await seedOperator(db, { code: 'demo', name: 'Demo Travels', ownerPhone: '9000000001', days: 7 });
  await addStaff(demo.operatorId);
  await addStaff((await seedOperator(db, { code: 'other', name: 'Other Travels', ownerPhone: '9000000001', days: 2 })).operatorId);
  await seedPlatform(db, '9000000000');
  tripId = (await one<{ id: number }>(db, `select id from trips where operator_id = $1 and travel_date = current_date + 3 order by departs_at limit 1`, [demo.operatorId]))!.id;
  clerk = await login('demo', '9000000002');
});

afterAll(async () => {
  await app.close();
  await db.close();
});

describe('sign in', () => {
  it('rejects a wrong code and accepts the right one once', async () => {
    await app.inject({ method: 'POST', url: '/api/auth/otp', payload: { operatorCode: 'demo', phone: '9000000001' } });
    const code = sent['9000000001'].slice(0, 6);
    const wrong = await app.inject({ method: 'POST', url: '/api/auth/verify', payload: { operatorCode: 'demo', phone: '9000000001', code: code === '000000' ? '111111' : '000000' } });
    expect(wrong.statusCode).toBe(401);
    const right = await app.inject({ method: 'POST', url: '/api/auth/verify', payload: { operatorCode: 'demo', phone: '9000000001', code } });
    expect(right.json().role).toBe('owner');
    const reused = await app.inject({ method: 'POST', url: '/api/auth/verify', payload: { operatorCode: 'demo', phone: '9000000001', code } });
    expect(reused.statusCode).toBe(401);
  });

  it('blocks clerks from setup endpoints', async () => {
    const res = await call(clerk, 'POST', '/api/stops', { name: 'X', city: 'Y' });
    expect(res.statusCode).toBe(403);
  });
});

describe('seat ledger', () => {
  it('books a seat at the counter and shows it as booked', async () => {
    const h = await hold(clerk, ['L1']);
    expect(h.statusCode).toBe(200);
    expect(h.json().amountPaise).toBe(110000);
    const b = await call(clerk, 'POST', '/api/bookings', { holdId: h.json().holdId, contactPhone: '9876543210', passengers: [passenger('L1')] });
    expect(b.json().pnr).toMatch(/^[A-Z2-9]{8}$/);
    const map = await call(clerk, 'GET', `/api/trips/${tripId}/seats?from=0&to=3`);
    expect(map.json().seats.find((s: any) => s.id === 'L1').state).toBe('booked');
  });

  it('refuses a second hold on the same seat and leg', async () => {
    expect((await hold(clerk, ['L2'])).statusCode).toBe(200);
    expect((await hold(clerk, ['L2'])).statusCode).toBe(409);
  });

  it('sells one seat to passengers on legs that do not overlap', async () => {
    expect((await hold(clerk, ['L5'], 0, 1)).statusCode).toBe(200);
    expect((await hold(clerk, ['L5'], 2, 3)).statusCode).toBe(200);
    expect((await hold(clerk, ['L5'], 1, 2)).statusCode).toBe(200);
    expect((await hold(clerk, ['L5'], 0, 2)).statusCode).toBe(409);
  });

  it('lets exactly one of many simultaneous holds win', async () => {
    const results = await Promise.all(Array.from({ length: 20 }, () => hold(clerk, ['U9'])));
    expect(results.filter(r => r.statusCode === 200)).toHaveLength(1);
    expect(results.filter(r => r.statusCode === 409)).toHaveLength(19);
  });

  it('frees seats from expired holds and refuses to confirm them', async () => {
    const h = (await hold(clerk, ['U1'])).json();
    await db.query(`update holds set expires_at = now() - interval '1 second' where id = $1`, [h.holdId]);
    expect((await hold(clerk, ['U1'])).statusCode).toBe(200);
    const late = await call(clerk, 'POST', '/api/bookings', { holdId: h.holdId, contactPhone: '9876543210', passengers: [passenger('U1')] });
    expect(late.statusCode).toBe(410);
  });

  it('needs one passenger per held seat', async () => {
    const h = (await hold(clerk, ['U2', 'U3'])).json();
    const res = await call(clerk, 'POST', '/api/bookings', { holdId: h.holdId, contactPhone: '9876543210', passengers: [passenger('U2')] });
    expect(res.statusCode).toBe(400);
  });

  it('cancels part of a booking, refunds by policy and frees the seat', async () => {
    const h = (await hold(clerk, ['U4', 'U5'])).json();
    const { pnr } = (await call(clerk, 'POST', '/api/bookings', { holdId: h.holdId, contactPhone: '9876543210', passengers: [passenger('U4'), passenger('U5')] })).json();
    const c = await call(clerk, 'POST', `/api/bookings/${pnr}/cancel`, { seatIds: ['U4'] });
    expect(c.json()).toMatchObject({ refundPercent: 90, refundPaise: 138600 });
    expect((await hold(clerk, ['U4'])).statusCode).toBe(200);
    expect((await call(clerk, 'GET', `/api/bookings/${pnr}`)).json().status).toBe('confirmed');
  });

  it('keeps operators apart', async () => {
    const outsider = await login('other', '9000000002');
    expect((await call(outsider, 'GET', `/api/trips/${tripId}/seats?from=0&to=3`)).statusCode).toBe(404);
  });

  it('applies the refund slab for the time left', () => {
    const policy = [{ hoursBefore: 24, refundPct: 90 }, { hoursBefore: 6, refundPct: 50 }, { hoursBefore: 0, refundPct: 0 }];
    expect([refundPercent(policy, 30), refundPercent(policy, 10), refundPercent(policy, 2), refundPercent(policy, -1)]).toEqual([90, 50, 0, 0]);
  });
});

describe('owner setup', () => {
  it('rejects two seats in the same place', async () => {
    const owner = await login('demo', '9000000001');
    const layout = [{ id: 'A', deck: 'lower', row: 0, col: 0, type: 'seater' }, { id: 'B', deck: 'lower', row: 0, col: 0, type: 'sleeper' }];
    expect((await call(owner, 'POST', '/api/buses', { regNo: 'KA01ZZ0001', name: 'Clash', layout })).statusCode).toBe(400);
    const underSleeper = [{ id: 'A', deck: 'lower', row: 0, col: 0, type: 'sleeper' }, { id: 'B', deck: 'lower', row: 1, col: 0, type: 'seater' }];
    expect((await call(owner, 'POST', '/api/buses', { regNo: 'KA01ZZ0001', name: 'Clash', layout: underSleeper })).statusCode).toBe(400);
  });

  it('stores toilets and exits, and keeps them clear of seats', async () => {
    const owner = await login('demo', '9000000001');
    const layout = [{ id: 'A', deck: 'lower', row: 0, col: 0, type: 'seater' }, { id: 'B', deck: 'lower', row: 0, col: 2, type: 'seater' }];
    const onSeat = [{ kind: 'toilet', deck: 'lower', row: 0, col: 2, w: 2 }];
    expect((await call(owner, 'POST', '/api/buses', { regNo: 'KA01ZZ0002', name: 'WC', layout, fixtures: onSeat })).statusCode).toBe(400);
    const fixtures = [{ kind: 'toilet', deck: 'lower', row: 1, col: 2, w: 2 }, { kind: 'exit', deck: 'lower', row: 2, side: 'left' }];
    const bus = await call(owner, 'POST', '/api/buses', { regNo: 'KA01ZZ0002', name: 'WC', layout, fixtures });
    expect(bus.statusCode).toBe(200);
    expect(bus.json().fixtures).toEqual(fixtures);
  });

  it('allows emergency exits on the back wall and in the walkway', async () => {
    const owner = await login('demo', '9000000001');
    const layout = [{ id: 'A', deck: 'lower', row: 0, col: 0, type: 'seater' }, { id: 'B', deck: 'lower', row: 0, col: 2, type: 'seater' }];
    const post = (regNo: string, fixtures: object[]) => call(owner, 'POST', '/api/buses', { regNo, name: 'Exits', layout, fixtures });
    const fixtures = [{ kind: 'exit', deck: 'lower', row: 0, side: 'back', col: 1 }, { kind: 'exit', deck: 'lower', row: 3, side: 'aisle', col: 1 }];
    const bus = await post('KA01ZZ0003', fixtures);
    expect(bus.statusCode).toBe(200);
    expect(bus.json().fixtures).toEqual(fixtures);
    expect((await post('KA01ZZ0004', [{ kind: 'exit', deck: 'lower', row: 3, side: 'aisle' }])).statusCode).toBe(400);
    expect((await post('KA01ZZ0005', [{ kind: 'exit', deck: 'lower', row: 0, side: 'aisle', col: 0 }])).statusCode).toBe(400);
  });

  it('treats a seat beside either half of a sleeper as its neighbour', () => {
    const sleeper = { id: 'S', deck: 'lower', row: 2, col: 0, type: 'sleeper' };
    const layout = [sleeper, { id: 'A', deck: 'lower', row: 2, col: 1, type: 'seater' }, { id: 'B', deck: 'lower', row: 3, col: 1, type: 'seater' }, { id: 'C', deck: 'lower', row: 4, col: 1, type: 'seater' }];
    expect(neighbours(layout, sleeper).map(s => s.id)).toEqual(['A', 'B']);
  });

  it('sets up a bus, route, fares and schedule, then sells on the new trips', async () => {
    const owner = await login('demo', '9000000001');
    const layout = Array.from({ length: 4 }, (_, i) => ({ id: `S${i + 1}`, deck: 'lower', row: Math.floor(i / 2), col: i % 2, type: 'seater' }));
    const bus = (await call(owner, 'POST', '/api/buses', { regNo: 'KA01ZZ9999', name: 'Mini', layout })).json();
    const a = (await call(owner, 'POST', '/api/stops', { name: 'Hosur', city: 'Hosur' })).json();
    const b = (await call(owner, 'POST', '/api/stops', { name: 'Salem', city: 'Salem' })).json();
    const route = (await call(owner, 'POST', '/api/routes', { name: 'Hosur to Salem', stops: [{ stopId: a.id, offsetMin: 0 }, { stopId: b.id, offsetMin: 180 }] })).json();
    expect((await app.inject({ method: 'PUT', url: `/api/routes/${route.id}/fares`, headers: { authorization: `Bearer ${owner}` }, payload: { fares: [{ fromSeq: 0, toSeq: 1, seatType: 'seater', amountPaise: 40000 }] } })).statusCode).toBe(200);
    expect((await call(owner, 'GET', `/api/routes/${route.id}/fares`)).json()).toEqual([{ fromSeq: 0, toSeq: 1, seatType: 'seater', amountPaise: 40000 }]);
    const schedule = (await call(owner, 'POST', '/api/schedules', { routeId: route.id, busId: bus.id, departTime: '07:15', days: [0, 1, 2, 3, 4, 5, 6] })).json();
    const date = (await one<{ d: string }>(db, `select (current_date + 5)::text as d`))!.d;
    expect((await call(owner, 'POST', `/api/schedules/${schedule.id}/trips`, { from: date, to: date })).json().created).toBe(1);
    const listed = (await call(owner, 'GET', '/api/schedules')).json().find((s: any) => s.id === schedule.id);
    expect(listed).toMatchObject({ depart_time: '07:15', trips: 1, first_trip: date });
    const trip = (await call(owner, 'GET', `/api/trips?date=${date}`)).json().find((t: any) => t.route_id === route.id);
    const h = await call(owner, 'POST', '/api/holds', { tripId: trip.id, fromSeq: 0, toSeq: 1, seatIds: ['S1'] });
    expect(h.json().amountPaise).toBe(40000);
  });

  it('edits a bus layout without moving seats booked on upcoming trips', async () => {
    const owner = await login('demo', '9000000001');
    const seat = (id: string, row: number, col: number) => ({ id, deck: 'lower', row, col, type: 'seater' });
    const layout = [seat('S1', 0, 0), seat('S2', 0, 1), seat('S3', 1, 0), seat('S4', 1, 1)];
    const bus = (await call(owner, 'POST', '/api/buses', { regNo: 'KA01ZZ8888', name: 'Editable', layout })).json();
    const stops = [{ city: 'Hosur', name: 'Hosur', offsetMin: 0 }, { city: 'Salem', name: 'Salem', offsetMin: 180 }];
    const route = (await call(owner, 'POST', '/api/routes', { name: 'Hosur to Salem', busId: bus.id, stops })).json();
    await call(owner, 'PUT', `/api/routes/${route.id}/fares`, { fares: [{ fromSeq: 0, toSeq: 1, seatType: 'seater', amountPaise: 40000 }] });
    const schedule = (await call(owner, 'POST', '/api/schedules', { routeId: route.id, busId: bus.id, departTime: '07:15', days: [0, 1, 2, 3, 4, 5, 6] })).json();
    const date = (await one<{ d: string }>(db, `select (current_date + 6)::text as d`))!.d;
    const trip = (await call(owner, 'POST', `/api/schedules/${schedule.id}/trips`, { from: date, to: date })).json().tripIds[0];
    const h = (await call(owner, 'POST', '/api/holds', { tripId: trip, fromSeq: 0, toSeq: 1, seatIds: ['S1'] })).json();
    expect((await call(owner, 'POST', '/api/bookings', { holdId: h.holdId, contactPhone: '9876555555', passengers: [passenger('S1')] })).statusCode).toBe(200);
    const put = (l: object[]) => call(owner, 'PUT', `/api/buses/${bus.id}`, { regNo: 'KA01ZZ8888', name: 'Editable', layout: l });
    const seats = async () => (await db.query<{ seat_id: string }>('select seat_id from seat_inventory where trip_id = $1 order by seat_id', [trip])).rows.map(r => r.seat_id);

    const movedRes = await put([seat('S1', 2, 0), seat('S2', 0, 1), seat('S3', 1, 0), seat('S4', 1, 1)]);
    expect(movedRes.statusCode).toBe(409);
    expect(movedRes.json().error ?? movedRes.json().message).toMatch(/S1/);
    expect((await put([seat('S2', 0, 1), seat('S3', 1, 0)])).statusCode).toBe(409);

    const edited = await put([seat('S1', 0, 0), seat('S2', 0, 1), seat('S3', 1, 0), seat('S5', 2, 0)]);
    expect(edited.statusCode).toBe(200);
    expect(edited.json().layout).toHaveLength(4);
    expect(await seats()).toEqual(['S1', 'S2', 'S3', 'S5']);
  });

  it('keeps routes with their bus and reuses a stop typed the same way on another bus', async () => {
    const owner = await login('demo', '9000000001');
    const layout = [{ id: 'S1', deck: 'lower', row: 0, col: 0, type: 'seater' }];
    const bus = (await call(owner, 'POST', '/api/buses', { regNo: 'KA01ZZ7777', name: 'Own route', layout })).json();
    const typed = [{ city: 'Hosur', name: 'Hosur', offsetMin: 0 }, { city: 'Vellore', name: 'Green Circle', offsetMin: 150 }];
    const route = (await call(owner, 'POST', '/api/routes', { name: 'Hosur to Vellore', busId: bus.id, stops: typed })).json();
    const listed = (await call(owner, 'GET', '/api/routes')).json().find((r: any) => r.id === route.id);
    expect(listed.bus_id).toBe(bus.id);
    expect(listed.stops.map((s: any) => [s.city, s.name])).toEqual([['Hosur', 'Hosur'], ['Vellore', 'Green Circle']]);
    const hosur = (await call(owner, 'GET', '/api/stops')).json().filter((s: any) => s.city === 'Hosur' && s.name === 'Hosur');
    expect(hosur).toHaveLength(1);
    const dup = [{ city: 'Hosur', name: 'Hosur', offsetMin: 0 }, { city: 'hosur', name: 'HOSUR', offsetMin: 60 }];
    expect((await call(owner, 'POST', '/api/routes', { name: 'Loop', busId: bus.id, stops: dup })).statusCode).toBe(400);
    expect((await call(owner, 'POST', '/api/routes', { name: 'Elsewhere', busId: 999999, stops: typed })).statusCode).toBe(404);
  });
});

describe('online payments', () => {
  const sign = (body: string) => createHmac('sha256', WEBHOOK_SECRET).update(body).digest('hex');
  const webhook = (orderId: string, signature?: string) => {
    const body = JSON.stringify({ event: 'order.paid', orderId });
    return app.inject({ method: 'POST', url: '/payments/webhook', payload: body, headers: { 'content-type': 'application/json', 'x-signature': signature ?? sign(body) } });
  };
  const order = async (seat: string) => {
    const h = (await app.inject({ method: 'POST', url: '/public/demo/holds', payload: { tripId, fromSeq: 1, toSeq: 3, seatIds: [seat] } })).json();
    const o = await app.inject({ method: 'POST', url: '/public/demo/payments', payload: { holdId: h.holdId, contactPhone: '9876500000', passengers: [passenger(seat)] } });
    return { holdId: h.holdId, ...o.json() };
  };

  it('confirms the booking when a signed payment arrives, once', async () => {
    const o = await order('L10');
    expect((await webhook(o.orderId, 'bad')).statusCode).toBe(401);
    const paid = (await webhook(o.orderId)).json();
    expect(paid.status).toBe('paid');
    expect((await webhook(o.orderId)).json().status).toBe('paid');
    const lookup = await app.inject({ method: 'GET', url: `/public/demo/bookings/${paid.pnr}?phone=9876500000` });
    expect(lookup.json().passengers[0].seatId).toBe('L10');
  });

  it('reports payment status to the site', async () => {
    const o = await order('L12');
    const status = () => app.inject({ method: 'GET', url: `/public/demo/payments/${o.orderId}` }).then(r => r.json());
    expect(await status()).toMatchObject({ status: 'created', pnr: null });
    const paid = (await webhook(o.orderId)).json();
    expect(await status()).toMatchObject({ status: 'paid', pnr: paid.pnr });
    expect((await app.inject({ method: 'GET', url: `/public/other/payments/${o.orderId}` })).statusCode).toBe(404);
  });

  it('flags a refund when payment arrives after the hold expired and the seat sold', async () => {
    const o = await order('L11');
    await db.query(`update holds set expires_at = now() - interval '1 second' where id = $1`, [o.holdId]);
    expect((await webhook(o.orderId)).json().status).toBe('refund_required');
  });
});

describe('agents', () => {
  it('books at the agent commission rate, keeps the rate on the booking and cancels by policy', async () => {
    const agent = await login('demo', '9000000004');
    expect((await call(agent, 'GET', '/api/agent/me')).json()).toMatchObject({ commission_bp: 1000 });

    const h = (await hold(agent, ['L13'])).json();
    expect(h.amountPaise).toBe(110000);
    const booked = (await call(agent, 'POST', '/api/agent/bookings', { holdId: h.holdId, contactPhone: '9876511111', passengers: [passenger('L13')] })).json();
    expect(booked).toMatchObject({ commissionPaise: 11000 });
    expect(booked.balancePaise).toBeUndefined();
    expect((await one(db, 'select commission_bp from bookings where pnr = $1', [booked.pnr]))).toEqual({ commission_bp: 1000 });

    expect((await call(agent, 'GET', `/api/bookings/${booked.pnr}`)).statusCode).toBe(403);
    expect((await call(agent, 'GET', `/api/trips/${tripId}/manifest`)).statusCode).toBe(403);
    expect((await call(agent, 'GET', '/api/agent/wallet')).statusCode).toBe(404);

    const cancelled = (await call(agent, 'POST', `/api/agent/bookings/${booked.pnr}/cancel`, {})).json();
    expect(cancelled).toMatchObject({ refundPaise: 99000 });
    expect((await call(clerk, 'POST', `/api/agent/bookings/${booked.pnr}/cancel`, {})).statusCode).toBe(403);
  });

  it('adds agents with their own commission and refuses duplicates', async () => {
    const owner = await login('demo', '9000000001');
    const { id } = (await call(owner, 'POST', '/api/agents', { name: 'Coastal Tours', phone: '9000000005', commissionBp: 500 })).json();
    expect((await call(owner, 'POST', '/api/agents', { name: 'Dup', phone: '9000000005', commissionBp: 0 })).statusCode).toBe(409);
    const agent = await login('demo', '9000000005');
    const h = (await hold(agent, ['L14'])).json();
    const res = (await call(agent, 'POST', '/api/agent/bookings', { holdId: h.holdId, contactPhone: '9876522222', passengers: [passenger('L14')] })).json();
    expect(res.commissionPaise).toBe(Math.floor(h.amountPaise * 0.05));
    const listed = (await call(owner, 'GET', '/api/agents')).json().find((a: any) => a.id === id);
    expect(listed).toEqual(expect.objectContaining({ commission_bp: 500, active: true }));
    expect(listed.balance_paise).toBeUndefined();
  });

});

describe('agents working with several operators', () => {
  it('lists the operators that added the agent, switches between them and shows bookings from all', async () => {
    const agent = await login('demo', '9000000004');
    const ops = (await call(agent, 'GET', '/api/agent/operators')).json();
    expect(ops.map((o: any) => o.name)).toHaveLength(2);
    expect(ops[0]).toHaveProperty('logo_url');
    const other = (await one<{ id: number }>(db, `select id from operators where code = 'other'`))!;
    expect((await call(agent, 'POST', '/api/agent/switch', { operatorId: 999999 })).statusCode).toBe(404);
    const otherToken = (await call(agent, 'POST', '/api/agent/switch', { operatorId: other.id })).json().token;
    expect((await call(otherToken, 'GET', '/api/agent/me')).statusCode).toBe(200);
    const otherTrip = (await one<{ id: number }>(db, 'select id from trips where operator_id = $1 order by departs_at limit 1', [other.id]))!.id;
    const h = (await call(otherToken, 'POST', '/api/holds', { tripId: otherTrip, fromSeq: 0, toSeq: 3, seatIds: ['U1'] })).json();
    const booked = (await call(otherToken, 'POST', '/api/agent/bookings', { holdId: h.holdId, contactPhone: '9876544444', passengers: [passenger('U1')] })).json();
    const listed = (await call(agent, 'GET', '/api/agent/bookings')).json().find((b: any) => b.pnr === booked.pnr);
    expect(listed).toBeDefined();
    expect(new Set((await call(agent, 'GET', '/api/agent/bookings')).json().map((b: any) => b.operator)).size).toBe(2);
    expect((await call(agent, 'POST', `/api/agent/bookings/${booked.pnr}/cancel`, {})).statusCode).toBe(200);
    expect((await call(clerk, 'POST', '/api/agent/switch', { operatorId: other.id })).statusCode).toBe(403);
  });
});

describe('seat rules, blocks and boarding', () => {
  let trip2: number;
  const holdOn = (token: string, seatIds: string[], fromSeq = 0, toSeq = 3) => call(token, 'POST', '/api/holds', { tripId: trip2, fromSeq, toSeq, seatIds });
  const book = async (seats: [string, 'M' | 'F' | 'O'][], fromSeq = 0, toSeq = 3) => {
    const h = await holdOn(clerk, seats.map(s => s[0]), fromSeq, toSeq);
    if (h.statusCode !== 200) return h;
    const res = await call(clerk, 'POST', '/api/bookings', { holdId: h.json().holdId, contactPhone: '9876533333', passengers: seats.map(([seatId, gender]) => ({ seatId, name: `P ${seatId}`, age: 30, gender })) });
    if (res.statusCode !== 200) await call(clerk, 'DELETE', `/api/holds/${h.json().holdId}`);
    return res;
  };
  const map = async (token: string, from = 0, to = 3) => (await call(token, 'GET', `/api/trips/${trip2}/seats?from=${from}&to=${to}`)).json().seats as any[];
  const seat = (seats: any[], id: string) => seats.find(s => s.id === id);

  beforeAll(async () => {
    trip2 = (await one<{ id: number }>(db, `select t.id from trips t join operators o on o.id = t.operator_id where o.code = 'demo' and travel_date = current_date + 4 order by departs_at limit 1`))!.id;
  });

  it('keeps ladies seats for women', async () => {
    const res = await book([['L1', 'M']]);
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toMatch(/reserved for women/);
    expect((await book([['L1', 'O']])).statusCode).toBe(400);
    expect((await book([['L1', 'F']])).statusCode).toBe(200);
  });

  it('lets only a woman take the seat beside a woman, on overlapping legs only', async () => {
    expect((await book([['U2', 'F']])).statusCode).toBe(200);
    const blocked = await book([['U3', 'M']]);
    expect(blocked.statusCode).toBe(400);
    expect(blocked.json().error).toMatch(/next to a woman/);
    expect(seat(await map(clerk), 'U3')).toMatchObject({ state: 'available', ladiesOnly: true });
    expect(seat(await map(clerk), 'U2')).toMatchObject({ state: 'booked', bookedGender: 'F' });
    expect((await book([['U3', 'F']])).statusCode).toBe(200);

    expect((await book([['U5', 'F']], 0, 1)).statusCode).toBe(200);
    expect(seat(await map(clerk, 1, 3), 'U6').ladiesOnly).toBe(false);
    expect((await book([['U6', 'M']], 1, 3)).statusCode).toBe(200);
  });

  it('allows a man and a woman side by side in the same booking', async () => {
    expect((await book([['U8', 'M'], ['U9', 'F']])).statusCode).toBe(200);
  });

  it('shows ticket details to staff only', async () => {
    const staffSeat = seat(await map(clerk), 'U8');
    expect(staffSeat.tickets[0]).toMatchObject({ name: 'P U8', gender: 'M', phone: '9876533333', boarding: 'Koyambedu', drop: 'Majestic', bookedBy: 'Counter Clerk' });
    const agent = await login('demo', '9000000004');
    expect(seat(await map(agent), 'U8').tickets).toBeUndefined();
    const pub = (await app.inject({ method: 'GET', url: `/public/demo/trips/${trip2}/seats?from=0&to=3` })).json().seats;
    expect(seat(pub, 'U8').tickets).toBeUndefined();
    expect(seat(pub, 'U8').bookedGender).toBe('M');
  });

  it('blocks seats for everyone or reserves them for one channel', async () => {
    const owner = await login('demo', '9000000001');
    const agent = await login('demo', '9000000004');
    expect((await call(clerk, 'PUT', `/api/trips/${trip2}/blocks`, { seatIds: ['L10'], channel: null })).statusCode).toBe(403);
    expect((await call(owner, 'PUT', `/api/trips/${trip2}/blocks`, { seatIds: ['L10'], channel: null, reason: 'Staff travel' })).statusCode).toBe(200);
    expect((await holdOn(clerk, ['L10'])).statusCode).toBe(409);
    expect((await app.inject({ method: 'POST', url: '/public/demo/holds', payload: { tripId: trip2, fromSeq: 0, toSeq: 3, seatIds: ['L10'] } })).statusCode).toBe(409);
    expect(seat(await map(clerk), 'L10')).toMatchObject({ state: 'blocked', block: { channel: null, reason: 'Staff travel' } });
    const pub = (await app.inject({ method: 'GET', url: `/public/demo/trips/${trip2}/seats?from=0&to=3` })).json().seats;
    expect(seat(pub, 'L10').state).toBe('booked');

    await call(owner, 'PUT', `/api/trips/${trip2}/blocks`, { seatIds: ['L11'], channel: 'agent' });
    expect((await holdOn(clerk, ['L11'])).statusCode).toBe(409);
    expect(seat(await map(agent), 'L11')).toMatchObject({ state: 'available', quota: 'agent' });
    const agentHold = await holdOn(agent, ['L11']);
    expect(agentHold.statusCode).toBe(200);
    expect((await call(owner, 'PUT', `/api/trips/${trip2}/blocks`, { seatIds: ['L11'], channel: null })).statusCode).toBe(409);
    await call(agent, 'DELETE', `/api/holds/${agentHold.json().holdId}`);

    await call(owner, 'PUT', `/api/trips/${trip2}/blocks`, { seatIds: ['L12'], channel: 'ota' });
    await call(owner, 'PUT', `/api/trips/${trip2}/blocks`, { seatIds: ['L13'], channel: 'counter' });
    const snap = await snapshot(db, trip2, 'ota:log');
    expect(snap.seats.find(s => s.id === 'L12')!.blockedLegs).toEqual([]);
    expect(snap.seats.find(s => s.id === 'L13')!.blockedLegs).toEqual([0, 1, 2]);
    expect(snap.seats.find(s => s.id === 'L10')!.blockedLegs).toEqual([0, 1, 2]);

    const released = (await call(owner, 'POST', `/api/trips/${trip2}/blocks/release`, { seatIds: ['L10', 'L18'] })).json();
    expect(released.released).toEqual(['L10']);
    expect((await holdOn(clerk, ['L10'])).statusCode).toBe(200);
  });

  it('refuses bad blocks and lets reserved seats go at the release time', async () => {
    const owner = await login('demo', '9000000001');
    const put = (body: object) => call(owner, 'PUT', `/api/trips/${trip2}/blocks`, body);
    expect((await put({ seatIds: ['U2'], channel: null })).statusCode).toBe(409);
    expect((await put({ seatIds: ['Z9'], channel: null })).statusCode).toBe(400);
    expect((await put({ seatIds: ['L14'], channel: 'walk-in' })).statusCode).toBe(400);
    expect((await put({ seatIds: ['L14'], channel: 'agent', releaseHoursBefore: 720 })).statusCode).toBe(400);
    expect((await put({ seatIds: ['L14'], channel: 'agent', releaseHoursBefore: 2 })).json().releaseAt).toBeTruthy();
    expect((await holdOn(clerk, ['L14'])).statusCode).toBe(409);
    await db.query(`update seat_blocks set release_at = now() - interval '1 minute' where trip_id = $1 and seat_id = 'L14'`, [trip2]);
    expect(seat(await map(clerk), 'L14').state).toBe('available');
    expect((await holdOn(clerk, ['L14'])).statusCode).toBe(200);
  });

  it('marks boarding, and a boarded seat cannot be cancelled until unmarked', async () => {
    const crew = await login('demo', '9000000003');
    const booked = (await book([['L15', 'F'], ['L16', 'M']])).json();
    const board = (body: object) => call(crew, 'POST', `/api/trips/${trip2}/boarding`, body);
    expect((await board({ pnr: 'ZZZZZZZZ', boarded: true })).statusCode).toBe(404);
    expect((await board({ pnr: booked.pnr, seatIds: ['L1'], boarded: true })).statusCode).toBe(400);
    expect((await board({ pnr: booked.pnr, seatIds: ['L15'], boarded: true })).json().seats).toEqual(['L15']);
    const manifest = (await call(crew, 'GET', `/api/trips/${trip2}/manifest`)).json();
    expect(manifest.find((r: any) => r.seat_id === 'L15').boarded_at).toBeTruthy();
    expect(manifest.find((r: any) => r.seat_id === 'L16').boarded_at).toBeNull();
    expect(seat(await map(clerk), 'L15').tickets[0].boardedAt).toBeTruthy();

    const cancel = await call(clerk, 'POST', `/api/bookings/${booked.pnr}/cancel`, {});
    expect(cancel.statusCode).toBe(409);
    expect(cancel.json().error).toMatch(/L15 has already boarded/);
    expect((await call(clerk, 'POST', `/api/bookings/${booked.pnr}/cancel`, { seatIds: ['L16'] })).statusCode).toBe(200);
    expect((await board({ pnr: booked.pnr, seatIds: ['L16'], boarded: true })).statusCode).toBe(409);
    await board({ pnr: booked.pnr, boarded: false });
    expect((await call(clerk, 'POST', `/api/bookings/${booked.pnr}/cancel`, {})).statusCode).toBe(200);
  });
});

describe('login codes', () => {
  it('emails the code too, and still signs in when the SMS fails', async () => {
    const owner = await login('demo', '9000000001');
    expect((await call(owner, 'POST', '/api/agents', { name: 'Mail Agent', phone: '9811100001', email: 'not-an-email', commissionBp: 500 })).statusCode).toBe(400);
    expect((await call(owner, 'POST', '/api/agents', { name: 'Mail Agent', phone: '9811100001', email: ' Agent@Example.com ', commissionBp: 500 })).statusCode).toBe(200);
    expect((await call(owner, 'POST', '/api/agents', { name: 'Phone Agent', phone: '9811100002', email: '', commissionBp: 500 })).statusCode).toBe(200);
    const listed = (await call(owner, 'GET', '/api/agents')).json() as { phone: string; email: string | null }[];
    expect(listed.find(a => a.phone === '9811100001')?.email).toBe('agent@example.com');
    expect(listed.find(a => a.phone === '9811100002')?.email).toBeNull();

    const mails: Record<string, string> = {};
    const mailApp = await buildApp(db, {
      sms: { send: async () => { throw new Error('SMS down'); } },
      mail: { send: async (to, _subject, text) => void (mails[to] = text) },
      gateway: testGateway(WEBHOOK_SECRET),
    });
    try {
      const otp = await mailApp.inject({ method: 'POST', url: '/api/auth/otp', payload: { operatorCode: 'demo', phone: '9811100001' } });
      expect(otp.statusCode).toBe(200);
      const code = mails['agent@example.com'].slice(0, 6);
      const verified = await mailApp.inject({ method: 'POST', url: '/api/auth/verify', payload: { operatorCode: 'demo', phone: '9811100001', code } });
      expect(verified.json().role).toBe('agent');
      const noEmail = await mailApp.inject({ method: 'POST', url: '/api/auth/otp', payload: { operatorCode: 'demo', phone: '9811100002' } });
      expect(noEmail.statusCode).toBe(502);
    } finally {
      await mailApp.close();
    }
  });

  it('signs in through the MSG91 widget only for the number MSG91 verified', async () => {
    const owner = await login('demo', '9000000001');
    await call(owner, 'POST', '/api/agents', { name: 'Widget Agent', phone: '9811100003', commissionBp: 500 });
    const widgetApp = await buildApp(db, {
      sms: { send: async () => {} },
      widget: { widgetId: 'w-1', tokenAuth: 't-1', authKey: 'key-1' },
      gateway: testGateway(WEBHOOK_SECRET),
    });
    const tokenFor = (mobile: string) => `x.${Buffer.from(JSON.stringify({ identifier: mobile })).toString('base64url')}.y`;
    const reply = (body: object) => new Response(JSON.stringify(body), { status: 200 });
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => reply({ type: 'success', message: 'verified' }));
    const signIn = (accessToken: string) =>
      widgetApp.inject({ method: 'POST', url: '/api/auth/msg91', payload: { operatorCode: 'demo', phone: '9811100003', accessToken } });
    try {
      expect((await widgetApp.inject({ method: 'GET', url: '/api/auth/widget' })).json()).toEqual({ widgetId: 'w-1', tokenAuth: 't-1' });
      const ok = await signIn(tokenFor('919811100003'));
      expect(ok.json().role).toBe('agent');
      const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
      expect(url).toBe('https://control.msg91.com/api/v5/widget/verifyAccessToken');
      expect(JSON.parse(init.body as string)).toEqual({ authkey: 'key-1', 'access-token': tokenFor('919811100003') });
      expect((await signIn(tokenFor('919999999999'))).statusCode).toBe(401);
      fetchSpy.mockImplementation(async () => reply({ type: 'error', message: 'invalid token' }));
      expect((await signIn(tokenFor('919811100003'))).statusCode).toBe(401);
    } finally {
      fetchSpy.mockRestore();
      await widgetApp.close();
    }
    const plain = await buildApp(db, { sms: { send: async () => {} }, gateway: testGateway(WEBHOOK_SECRET) });
    try {
      expect((await plain.inject({ method: 'GET', url: '/api/auth/widget' })).json()).toEqual({});
      expect((await plain.inject({ method: 'POST', url: '/api/auth/msg91', payload: { operatorCode: 'demo', phone: '9811100003', accessToken: 'abcdefghijk' } })).statusCode).toBe(404);
    } finally {
      await plain.close();
    }
  });

  it('needs a real way to send codes', () => {
    expect(codeSendersFromEnv({ SMTP_URL: 'smtp://user:pass@localhost:2525' }).mail).toBeDefined();
    expect(codeSendersFromEnv({ MSG91_WIDGET_ID: 'w', MSG91_WIDGET_TOKEN: 't', MSG91_AUTHKEY: 'k' }).widget?.authKey).toBe('k');
  });
});

describe('test-only shortcuts', () => {
  it('are gone: no code-free sign-in, no fake payments, no codes in the log', async () => {
    expect((await app.inject({ method: 'POST', url: '/api/auth/dev', payload: { role: 'owner' } })).statusCode).toBe(404);
    expect(gatewayFromEnv({})).toBeNull();
    expect(() => codeSendersFromEnv({})).toThrow(/MSG91|SMTP_URL/);
    const noPayments = await buildApp(db, { sms: { send: async () => {} }, gateway: null });
    try {
      const h = (await noPayments.inject({ method: 'POST', url: '/public/demo/holds', payload: { tripId, fromSeq: 1, toSeq: 3, seatIds: ['L14'] } })).json();
      const pay = await noPayments.inject({ method: 'POST', url: '/public/demo/payments', payload: { holdId: h.holdId, contactPhone: '9876500000', passengers: [passenger('L14')] } });
      expect(pay.statusCode).toBe(503);
    } finally {
      await noPayments.close();
    }
  });
});

describe('OTA channels', () => {
  it('takes bookings from an OTA by API key and pushes availability back', async () => {
    const owner = await login('demo', '9000000001');
    expect((await call(owner, 'POST', '/api/ota-channels', { provider: 'log' })).statusCode).toBe(403);
    const team = await login('platform', '9000000000');
    const demoId = (await call(team, 'GET', '/api/platform/operators')).json().find((o: { code: string }) => o.code === 'demo').id;
    const opened = (await call(team, 'POST', `/api/platform/operators/${demoId}/open`)).json().token;
    const { apiKey } = (await call(opened, 'POST', '/api/ota-channels', { provider: 'log' })).json();
    const headers = { 'x-api-key': apiKey };
    expect((await app.inject({ method: 'POST', url: '/ota/v1/holds', payload: { tripId, fromSeq: 0, toSeq: 3, seatIds: ['U12'] } })).statusCode).toBe(401);
    const h = (await app.inject({ method: 'POST', url: '/ota/v1/holds', headers, payload: { tripId, fromSeq: 0, toSeq: 1, seatIds: ['U12'] } })).json();
    const b = await app.inject({ method: 'POST', url: '/ota/v1/bookings', headers, payload: { holdId: h.holdId, contactPhone: '9876511111', externalRef: 'RB-123', passengers: [passenger('U12')] } });
    expect(b.json().pnr).toBeTruthy();

    const pushed: TripSnapshot[] = [];
    await processSyncEvents(db, { log: () => ({ pushAvailability: async s => void pushed.push(s) }) });
    const snap = pushed.find(s => s.tripId === tripId)!;
    expect(snap.seats.find(s => s.id === 'U12')!.blockedLegs).toEqual([0]);
    expect(snap.seats.find(s => s.id === 'L1')!.blockedLegs).toEqual([0, 1, 2]);
    expect(await processSyncEvents(db)).toBe(0);

    const stops = (await app.inject({ method: 'GET', url: '/ota/v1/stops', headers })).json();
    expect(stops.map((s: { city: string }) => s.city)).toContain('Bengaluru');

    const early = (await app.inject({ method: 'POST', url: '/ota/v1/holds', headers, payload: { tripId, fromSeq: 0, toSeq: 3, seatIds: ['U13'] } })).json();
    expect((await app.inject({ method: 'DELETE', url: `/ota/v1/holds/${early.holdId}`, headers })).json()).toEqual({ released: true });
    expect((await app.inject({ method: 'DELETE', url: `/ota/v1/holds/${early.holdId}`, headers })).statusCode).toBe(404);
    const again = await app.inject({ method: 'POST', url: '/ota/v1/holds', headers, payload: { tripId, fromSeq: 0, toSeq: 3, seatIds: ['U13'] } });
    expect(again.statusCode).toBe(200);

    const pnr = b.json().pnr;
    const quote = (await app.inject({ method: 'POST', url: `/ota/v1/bookings/${pnr}/cancel/quote`, headers, payload: {} })).json();
    expect(quote).toMatchObject({ pnr, cancelledSeats: ['U12'] });
    expect((await app.inject({ method: 'GET', url: `/ota/v1/bookings/${pnr}`, headers })).json().status).toBe('confirmed');
    const cancelled = (await app.inject({ method: 'POST', url: `/ota/v1/bookings/${pnr}/cancel`, headers, payload: {} })).json();
    expect(cancelled.refundPaise).toBe(quote.refundPaise);
  });
});

describe('team', () => {
  it('lets the owner add and manage staff, and change their own email', async () => {
    const owner = await login('demo', '9000000001');
    expect((await call(clerk, 'GET', '/api/staff')).statusCode).toBe(403);
    expect((await call(owner, 'POST', '/api/staff', { name: 'Asha', phone: '9822200001', email: 'asha@example.com', role: 'manager' })).statusCode).toBe(200);
    expect((await call(owner, 'POST', '/api/staff', { name: 'Dup', phone: '9822200001', role: 'clerk' })).statusCode).toBe(409);
    expect((await call(owner, 'POST', '/api/staff', { name: 'Nope', phone: '9822200002', role: 'owner' })).statusCode).toBe(400);
    const list = (await call(owner, 'GET', '/api/staff')).json() as { id: number; phone: string; role: string; me: boolean; email: string | null }[];
    const asha = list.find(u => u.phone === '9822200001')!;
    const me = list.find(u => u.me)!;
    expect(me.role).toBe('owner');
    expect(list.some(u => u.role === 'agent')).toBe(false);

    expect((await call(owner, 'PATCH', `/api/staff/${asha.id}`, { role: 'clerk', active: false })).statusCode).toBe(200);
    expect((await call(owner, 'PATCH', `/api/staff/${me.id}`, { email: 'Owner@Example.com' })).statusCode).toBe(200);
    expect((await call(owner, 'PATCH', `/api/staff/${me.id}`, { active: false })).statusCode).toBe(403);
    const after = (await call(owner, 'GET', '/api/staff')).json() as typeof list & { active: boolean }[];
    expect(after.find(u => u.id === asha.id)).toMatchObject({ role: 'clerk', active: false });
    expect(after.find(u => u.me)!.email).toBe('owner@example.com');
    const agentId = (await call(owner, 'GET', '/api/agents')).json()[0].id;
    expect((await call(owner, 'PATCH', `/api/staff/${agentId}`, { role: 'clerk' })).statusCode).toBe(404);
  });
});

describe('platform team', () => {
  it('adds an operator, opens its account and is kept out of operator screens', async () => {
    const team = await login('platform', '9000000000');
    const owner = await login('demo', '9000000001');
    expect((await call(owner, 'GET', '/api/platform/operators')).statusCode).toBe(403);
    expect((await call(team, 'GET', '/api/trips')).statusCode).toBe(403);

    const created = await call(team, 'POST', '/api/platform/operators', { code: 'Kaveri', name: 'Kaveri Travels', ownerName: 'Ravi', ownerPhone: '9812345678' });
    expect(created.statusCode).toBe(200);
    expect((await call(team, 'POST', '/api/platform/operators', { code: 'kaveri', name: 'Again', ownerName: 'X', ownerPhone: '9812345679' })).statusCode).toBe(409);

    const list = (await call(team, 'GET', '/api/platform/operators')).json();
    expect(list.map((o: { code: string }) => o.code)).toEqual(expect.arrayContaining(['demo', 'other', 'kaveri']));
    expect(list.find((o: { code: string }) => o.code === 'platform')).toBeUndefined();
    expect(list.find((o: { code: string }) => o.code === 'kaveri')).toMatchObject({ buses: 0, routes: 0, owner_phone: '9812345678' });

    const opened = (await call(team, 'POST', `/api/platform/operators/${created.json().id}/open`)).json().token;
    expect((await call(opened, 'GET', '/api/setup/status')).json()).toEqual({ buses: 0, stops: 0, routes: 0, fares: 0, schedules: 0 });
    expect((await call(opened, 'GET', '/api/buses')).json()).toEqual([]);
    expect((await call(owner, 'GET', '/api/setup/status')).json().schedules).toBeGreaterThan(0);
  });
});

describe('dashboard', () => {
  it('sums seats by type and sales by channel for a travel date', async () => {
    const { travel_date } = (await one<{ travel_date: string }>(db, `select to_char(travel_date, 'YYYY-MM-DD') as travel_date from trips where id = $1`, [tripId]))!;
    const res = await call(clerk, 'GET', `/api/dashboard?date=${travel_date}`);
    expect(res.statusCode).toBe(200);
    const d = res.json();
    const sold = d.byType.reduce((n: number, t: any) => n + t.sold, 0);
    expect(d.trips).toBeGreaterThan(0);
    expect(sold).toBeGreaterThan(0);
    expect(d.byType.every((t: any) => t.sold + t.blocked + t.held <= t.seats)).toBe(true);
    expect(d.byChannel.find((c: any) => c.channel === 'counter').seats).toBeGreaterThan(0);
    expect((await call(clerk, 'GET', '/api/dashboard?date=nope')).statusCode).toBe(400);
  });
});
