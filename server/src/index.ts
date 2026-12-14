import { setDefaultResultOrder } from 'node:dns';
import { connect } from './db.js';
import { buildApp } from './app.js';
import { releaseExpiredHolds } from './ledger.js';
import { processSyncEvents } from './ota.js';

// Provider IP allowlists (MSG91, Razorpay) are usually set up with IPv4 addresses.
setDefaultResultOrder('ipv4first');

const db = await connect(process.env.DATABASE_URL, process.env.PGLITE_DIR ?? '.data');
const app = await buildApp(db, { logger: true });

const every = (ms: number, task: () => Promise<unknown>) =>
  setInterval(() => task().catch(err => app.log.error(err)), ms).unref();

every(60_000, () => releaseExpiredHolds(db));
every(2_000, () => processSyncEvents(db));

await app.listen({ port: Number(process.env.PORT ?? 3000), host: process.env.HOST ?? '0.0.0.0' });

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, async () => {
    await app.close();
    await db.close();
    process.exit(0);
  });
}
