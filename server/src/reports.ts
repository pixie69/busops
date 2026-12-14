import { z } from 'zod';
import type { FastifyInstance } from 'fastify';
import type { Db } from './db.js';

export function register(app: FastifyInstance, db: Db) {
  const managers = { preHandler: app.requireRole('owner', 'manager') };

  app.get<{ Querystring: { date?: string } }>('/api/reports/collection', managers, async req => {
    const date = z.iso.date().parse(req.query.date);
    const { rows } = await db.query<{ channel: string; bookings: number; seats: number; gross_paise: number; refund_paise: number; gst_rate_bp: number }>(
      `select b.channel, count(distinct b.id)::int as bookings, count(bs.seat_id)::int as seats,
              sum(bs.fare_paise)::int as gross_paise, (select coalesce(sum(x.refund_paise), 0)::int from bookings x
                where x.operator_id = $1 and x.channel = b.channel and (x.created_at at time zone 'Asia/Kolkata')::date = $2) as refund_paise,
              max(o.gst_rate_bp) as gst_rate_bp
         from bookings b join booking_seats bs on bs.booking_id = b.id join operators o on o.id = b.operator_id
        where b.operator_id = $1 and (b.created_at at time zone 'Asia/Kolkata')::date = $2
        group by b.channel order by b.channel`,
      [req.user.op, date],
    );
    const channels = rows.map(r => {
      const net = r.gross_paise - r.refund_paise;
      return { channel: r.channel, bookings: r.bookings, seats: r.seats, grossPaise: r.gross_paise, refundPaise: r.refund_paise, netPaise: net, gstPaise: Math.round((net * r.gst_rate_bp) / (10_000 + r.gst_rate_bp)) };
    });
    const sum = (k: 'grossPaise' | 'refundPaise' | 'netPaise' | 'gstPaise') => channels.reduce((s, c) => s + c[k], 0);
    return { date, channels, totals: { grossPaise: sum('grossPaise'), refundPaise: sum('refundPaise'), netPaise: sum('netPaise'), gstPaise: sum('gstPaise') } };
  });

  app.get<{ Querystring: { date?: string } }>('/api/reports/occupancy', managers, async req => {
    const date = z.iso.date().parse(req.query.date);
    return (await db.query(
      `select t.id as trip_id, r.name as route, b.reg_no, t.departs_at,
              (select count(*)::int from seat_inventory si where si.trip_id = t.id) as seats,
              count(bs.seat_id) filter (where bs.status = 'confirmed')::int as sold,
              coalesce(sum(bs.fare_paise) filter (where bs.status = 'confirmed'), 0)::int as revenue_paise
         from trips t join routes r on r.id = t.route_id join buses b on b.id = t.bus_id
         left join bookings bk on bk.trip_id = t.id left join booking_seats bs on bs.booking_id = bk.id
        where t.operator_id = $1 and t.travel_date = $2
        group by t.id, r.name, b.reg_no order by t.departs_at`,
      [req.user.op, date],
    )).rows;
  });
}
