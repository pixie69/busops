import { createHmac, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { type Db, one } from './db.js';
import { AppError, fail } from './errors.js';
import { confirmHold } from './ledger.js';
import { confirmSchema, operatorByCode } from './bookings.js';

export interface PaymentGateway {
  name: string;
  publicKey: string;
  createOrder(amountPaise: number, receipt: string): Promise<string>;
  verifySignature(rawBody: string, signature: string): boolean;
  paidOrderId(event: any): string | null;
}

export const hmacMatches = (secret: string, body: string, signature: string) => {
  const expected = Buffer.from(createHmac('sha256', secret).update(body).digest('hex'));
  const given = Buffer.from(signature);
  return expected.length === given.length && timingSafeEqual(expected, given);
};

export function razorpay(keyId: string, keySecret: string, webhookSecret: string): PaymentGateway {
  return {
    name: 'razorpay',
    publicKey: keyId,
    async createOrder(amount, receipt) {
      const res = await fetch('https://api.razorpay.com/v1/orders', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Basic ${Buffer.from(`${keyId}:${keySecret}`).toString('base64')}` },
        body: JSON.stringify({ amount, currency: 'INR', receipt }),
      });
      if (!res.ok) fail(502, 'Payment gateway is unavailable');
      return ((await res.json()) as { id: string }).id;
    },
    verifySignature: (body, signature) => hmacMatches(webhookSecret, body, signature),
    paidOrderId: event => (event?.event === 'order.paid' ? event.payload?.order?.entity?.id ?? null : null),
  };
}

export function gatewayFromEnv(env = process.env): PaymentGateway | null {
  if (!env.RAZORPAY_KEY_ID || !env.RAZORPAY_KEY_SECRET || !env.RAZORPAY_WEBHOOK_SECRET) return null;
  return razorpay(env.RAZORPAY_KEY_ID, env.RAZORPAY_KEY_SECRET, env.RAZORPAY_WEBHOOK_SECRET);
}

export async function settleOrder(db: Db, orderId: string) {
  const payment = await one<{ id: number; operator_id: number; hold_id: string; status: string; checkout: any; booking_id: number | null }>(
    db,
    'select * from payments where provider_order_id = $1',
    [orderId],
  );
  if (!payment) return { status: 'unknown_order' };
  if (payment.status !== 'created') return { status: payment.status };
  try {
    const booking = await confirmHold(db, payment.operator_id, { holdId: payment.hold_id, ...payment.checkout });
    await db.query(`update payments set status = 'paid', booking_id = (select id from bookings where pnr = $2) where id = $1`, [payment.id, booking.pnr]);
    return { status: 'paid', pnr: booking.pnr };
  } catch (e) {
    if (!(e instanceof AppError) || ![409, 410].includes(e.status)) throw e;
    await db.query(`update payments set status = 'refund_required' where id = $1`, [payment.id]);
    return { status: 'refund_required' };
  }
}

export function register(app: FastifyInstance, db: Db, gateway: PaymentGateway | null) {
  app.post<{ Params: { code: string } }>('/public/:code/payments', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async req => {
    if (!gateway) fail(503, 'Online payments are not set up yet. Book at the counter or with an agent.');
    const op = await operatorByCode(db, req.params.code);
    const body = confirmSchema.parse(req.body);
    const hold = await one<{ amount_paise: number }>(
      db,
      `select amount_paise from holds where id = $1 and operator_id = $2 and channel = 'online' and expires_at > now()`,
      [body.holdId, op.id],
    );
    if (!hold) fail(410, 'Seat hold has expired');
    const orderId = await gateway!.createOrder(hold!.amount_paise, body.holdId);
    await db.query(
      'insert into payments (operator_id, hold_id, provider, provider_order_id, amount_paise, checkout) values ($1, $2, $3, $4, $5, $6)',
      [op.id, body.holdId, gateway!.name, orderId, hold!.amount_paise, JSON.stringify({ contactPhone: body.contactPhone, passengers: body.passengers })],
    );
    return { orderId, amountPaise: hold!.amount_paise, gateway: gateway!.name, keyId: gateway!.publicKey };
  });

  const ownOrder = async (code: string, orderId: string) => {
    const op = await operatorByCode(db, code);
    return (await one<{ status: string; pnr: string | null }>(
      db,
      'select p.status, b.pnr from payments p left join bookings b on b.id = p.booking_id where p.provider_order_id = $1 and p.operator_id = $2',
      [orderId, op.id],
    )) ?? fail(404, 'Payment not found');
  };

  app.get<{ Params: { code: string; orderId: string } }>('/public/:code/payments/:orderId', async req => ownOrder(req.params.code, req.params.orderId));

  app.post('/payments/webhook', async req => {
    if (!gateway) fail(503, 'Online payments are not set up');
    const signature = String(req.headers['x-razorpay-signature'] ?? req.headers['x-signature'] ?? '');
    if (!req.rawBody || !gateway!.verifySignature(req.rawBody, signature)) fail(401, 'Invalid signature');
    const orderId = gateway!.paidOrderId(req.body);
    return orderId ? settleOrder(db, orderId) : { status: 'ignored' };
  });
}
