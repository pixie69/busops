import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useEffect, useState } from 'react';
import { BusFront, ChevronLeft, ChevronRight, Clock, IndianRupee, Rocket, Ticket, CalendarDays } from 'lucide-react';
import { api, rupees, session, time, today, type Trip } from './api';
import { dayLabel, shiftDay } from './Counter';
import { setupDone, useResource, type SetupStatus } from './setup/Setup';

type Summary = {
  trips: number;
  byType: { seats: number; sold: number }[];
  byChannel: { seats: number; revenue_paise: number }[];
};

const greeting = () => {
  const hour = Number(new Intl.DateTimeFormat('en-IN', { hour: 'numeric', hourCycle: 'h23', timeZone: 'Asia/Kolkata' }).format(new Date()));
  return hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening';
};

const pct = (part: number, whole: number) => (whole ? Math.round((part / whole) * 100) : 0);

export function Dashboard({ onSetup }: { onSetup: () => void }) {
  const [date, setDate] = useState(today());
  const [data, setData] = useState<Summary | null>(null);
  const [trips, setTrips] = useState<Trip[]>([]);
  const [error, setError] = useState('');
  const status = useResource<SetupStatus>('/api/setup/status');
  const canSetup = ['owner', 'manager'].includes(session.role() ?? '');

  useEffect(() => {
    setData(null);
    setError('');
    Promise.all([api<Summary>(`/api/dashboard?date=${date}`), api<Trip[]>(`/api/trips?date=${date}`)])
      .then(([summary, list]) => (setData(summary), setTrips(list)))
      .catch(e => setError(e.message));
  }, [date]);

  const seats = data?.byType.reduce((n, t) => n + t.seats, 0) ?? 0;
  const sold = data?.byType.reduce((n, t) => n + t.sold, 0) ?? 0;
  const collected = data?.byChannel.reduce((n, c) => n + c.revenue_paise, 0) ?? 0;

  return (
    <div className="dashboard">
      <header className="dash-head">
        <div>
          <p className="muted">{new Date().toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'Asia/Kolkata' })}</p>
          <h1>{greeting()}</h1>
        </div>
        <div className="day-nav">
          <Tooltip><TooltipTrigger asChild><button aria-label="Previous day" onClick={() => setDate(d => shiftDay(d, -1))}><ChevronLeft size={18} aria-hidden="true" /></button></TooltipTrigger><TooltipContent>Previous day</TooltipContent></Tooltip>
          <label className="date-pill"><CalendarDays size={16} aria-hidden="true" />{new Date(date).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })}<input type="date" aria-label="Travel date" value={date} onChange={e => e.target.value && setDate(e.target.value)} /></label>
          <Tooltip><TooltipTrigger asChild><button aria-label="Next day" onClick={() => setDate(d => shiftDay(d, 1))}><ChevronRight size={18} aria-hidden="true" /></button></TooltipTrigger><TooltipContent>Next day</TooltipContent></Tooltip>
          <span className="day-label">{dayLabel(date)}</span>
        </div>
      </header>
      {error && <p className="notice error">{error}</p>}

      <div className="dash-body" aria-busy={!data}>
        {canSetup && status.data && !setupDone(status.data) && (
          <section className="dash-panel setup-callout">
            <Rocket size={28} className="callout-icon" aria-hidden="true" />
            <div>
              <h3>Finish setting up</h3>
              <p className="muted">Add your buses, stops, routes, fares and a schedule. Trips go on sale as soon as a schedule is saved.</p>
            </div>
            <button className="primary" onClick={onSetup}>Continue setup</button>
          </section>
        )}

        <dl className="dash-tiles">
          <div><dt><Ticket size={16} aria-hidden="true" /> Seats sold</dt><dd>{data ? sold : '–'}<small>{data ? ` of ${seats}` : ''}</small></dd></div>
          <div><dt><IndianRupee size={16} aria-hidden="true" /> Collected</dt><dd>{data ? rupees(collected) : '–'}</dd></div>
          <div><dt><BusFront size={16} aria-hidden="true" /> Trips</dt><dd>{data?.trips ?? '–'}</dd></div>
        </dl>

        <section className="dash-panel">
          <h3>{['Today', 'Tomorrow'].includes(dayLabel(date)) ? `${dayLabel(date)}'s trips` : 'Trips'}</h3>
          <ul className="dash-trips">
            {trips.map(t => (
              <li key={t.id}>
                <b><Clock size={14} aria-hidden="true" /> {time(t.departs_at)}</b>
                <span>{t.route}<small className="muted">{t.bus} · {t.reg_no}</small></span>
                <span className="bar-meter" aria-hidden="true"><i style={{ width: `${pct(t.sold, t.seats)}%` }} /></span>
                <span className="num">{t.sold} of {t.seats} sold</span>
              </li>
            ))}
            {data && !trips.length && <li className="empty"><BusFront size={40} aria-hidden="true" /><p>No trips on this date.</p></li>}
          </ul>
        </section>
      </div>
    </div>
  );
}
