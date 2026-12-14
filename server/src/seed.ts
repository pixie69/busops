import { pathToFileURL } from 'node:url';
import { type Db, one, connect } from './db.js';
import { phone } from './auth.js';
import { createChannel } from './ota.js';
import { generateTrips } from './inventory.js';
import type { Seat } from './ledger.js';

const deck = (prefix: string, deck: 'lower' | 'upper', type: Seat['type']): Seat[] =>
  Array.from({ length: 18 }, (_, i) => ({ id: `${prefix}${i + 1}`, deck, row: Math.floor(i / 3) * (type === 'sleeper' ? 2 : 1), col: [0, 2, 3][i % 3], type, ladies: deck === 'lower' && i < 3 }));

export const sampleLayout = [...deck('L', 'lower', 'semi_sleeper'), ...deck('U', 'upper', 'sleeper')];

const stops = [
  { name: 'Koyambedu', city: 'Chennai', offsetMin: 0 },
  { name: 'Vellore Bypass', city: 'Vellore', offsetMin: 150 },
  { name: 'Krishnagiri', city: 'Krishnagiri', offsetMin: 270 },
  { name: 'Majestic', city: 'Bengaluru', offsetMin: 390 },
];
const legPaise = { semi_sleeper: [45000, 30000, 35000], sleeper: [63000, 42000, 49000] };

const isoDate = (d: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(d);

export async function seedOperator(db: Db, { code, name, ownerPhone, days = 14 }: { code: string; name: string; ownerPhone: string; days?: number }) {
  return db.tx(async tx => {
    const op = (await one<{ id: number }>(tx, 'insert into operators (code, name) values ($1, $2) returning id', [code, name]))!.id;
    await tx.query(`insert into users (operator_id, phone, name, role) values ($1, $2, 'Owner', 'owner')`, [op, ownerPhone]);
    const bus = (await one<{ id: number }>(tx, `insert into buses (operator_id, reg_no, name, layout, amenities) values ($1, $2, $3, $4, $5) returning id`, [
      op, `TN01AB${1000 + op}`, 'Volvo 9600 Sleeper', JSON.stringify(sampleLayout), ['AC', 'Charging point', 'Water bottle', 'Blanket'],
    ]))!.id;
    const route = (await one<{ id: number }>(tx, 'insert into routes (operator_id, name, bus_id) values ($1, $2, $3) returning id', [op, 'Chennai to Bengaluru', bus]))!.id;
    for (const [seq, s] of stops.entries()) {
      const stop = (await one<{ id: number }>(tx, 'insert into stops (operator_id, name, city) values ($1, $2, $3) returning id', [op, s.name, s.city]))!.id;
      await tx.query('insert into route_stops (route_id, seq, stop_id, offset_min) values ($1, $2, $3, $4)', [route, seq, stop, s.offsetMin]);
    }
    for (const [type, legs] of Object.entries(legPaise)) {
      for (let from = 0; from < stops.length - 1; from++) {
        for (let to = from + 1; to < stops.length; to++) {
          const amount = legs.slice(from, to).reduce((a, b) => a + b, 0);
          await tx.query('insert into fares (route_id, from_seq, to_seq, seat_type, amount_paise) values ($1, $2, $3, $4, $5)', [route, from, to, type, amount]);
        }
      }
    }
    const schedules: number[] = [];
    for (const time of ['21:30', '23:00']) {
      schedules.push((await one<{ id: number }>(tx, 'insert into schedules (operator_id, route_id, bus_id, depart_time, days) values ($1, $2, $3, $4, $5) returning id', [op, route, bus, time, [0, 1, 2, 3, 4, 5, 6]]))!.id);
    }
    const from = new Date();
    const to = new Date(from.getTime() + (days - 1) * 86_400_000);
    for (const id of schedules) await generateTrips(tx, op, id, isoDate(from), isoDate(to));
    return { operatorId: op, busId: bus, routeId: route, scheduleIds: schedules };
  });
}

export async function seedPlatform(db: Db, masterPhone: string) {
  await db.query(`insert into operators (code, name) values ('platform', 'BusOps team') on conflict (code) do nothing`);
  await db.query(`insert into users (operator_id, phone, name, role) select id, $1, 'BusOps team', 'platform' from operators where code = 'platform' on conflict do nothing`, [masterPhone]);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const master = phone.safeParse(process.env.MASTER_PHONE);
  if (!master.success) throw new Error('Set MASTER_PHONE to your 10-digit mobile number, for example in server/.env');
  const db = await connect(process.env.DATABASE_URL, process.env.PGLITE_DIR ?? '.data');
  await seedPlatform(db, master.data);
  let test = await one<{ id: number }>(db, `select id from operators where code = 'test'`);
  if (!test) test = { id: (await seedOperator(db, { code: 'test', name: 'Test Travels', ownerPhone: master.data })).operatorId };
  if (!(await one(db, 'select 1 from ota_channels where operator_id = $1', [test.id]))) {
    const { apiKey } = await createChannel(db, test.id, 'log', {});
    console.info(`Test OTA key for the "test" operator (shown once, keep it safe): ${apiKey}`);
  }
  console.info(`Sign in as the BusOps team with operator code "platform", or as the test operator's owner with operator code "test". Both use ${master.data}.`);
  await db.close();
}
