import { useEffect, useState, type FormEvent } from 'react';
import { BusFront } from 'lucide-react';
import { api, rupees, time, today, type Seat, type StopRow } from './api';
import { SeatDecks, type Fixture } from './SeatDecks';
import { Logo } from './Logo';
import { Glow } from './Glow';

type Result = { trip_id: number; route: string; bus: string; amenities: string[]; from_seq: number; to_seq: number; boards_at: string; arrives_at: string; from_paise: number | null };
type Hold = { holdId: string; expiresAt: string; amountPaise: number };
type Order = { orderId: string; amountPaise: number; gateway: string; keyId: string };
type Ticket = {
  pnr: string; status: string; route: string; boarding: string; drop: string; departs_at: string; boards_at: string; arrives_at: string; total_paise: number; refund_paise: number; contact_phone: string;
  passengers: { seatId: string; name: string; age: number; gender: string; farePaise: number; status: string }[];
};
type Traveller = { name: string; age: string; gender: 'M' | 'F' | 'O' };

declare global {
  interface Window { Razorpay?: new (options: object) => { open: () => void } }
}

const longDate = (iso: string) => new Date(iso).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' });
const hours = (a: string, b: string) => {
  const min = Math.round((Date.parse(b) - Date.parse(a)) / 60000);
  return `${Math.floor(min / 60)}h ${String(min % 60).padStart(2, '0')}m`;
};
const wait = (ms: number) => new Promise(r => setTimeout(r, ms));

function loadRazorpay() {
  if (window.Razorpay) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'https://checkout.razorpay.com/v1/checkout.js';
    script.onload = () => resolve();
    script.onerror = () => reject(new Error('Could not load the payment page. Check your connection.'));
    document.head.append(script);
  });
}

const womenOnly = (s?: Seat) => !!s && (!!s.ladies || s.ladiesOnly);

export function Passenger({ code }: { code: string }) {
  const base = `/public/${encodeURIComponent(code)}`;
  const [operator, setOperator] = useState('');
  const [stops, setStops] = useState<StopRow[]>([]);
  const [tab, setTab] = useState<'book' | 'find'>('book');
  const [query, setQuery] = useState({ from: '', to: '', date: today() });
  const [results, setResults] = useState<Result[] | null>(null);
  const [trip, setTrip] = useState<Result | null>(null);
  const [seats, setSeats] = useState<Seat[]>([]);
  const [fixtures, setFixtures] = useState<Fixture[]>([]);
  const [picked, setPicked] = useState<string[]>([]);
  const [hold, setHold] = useState<Hold | null>(null);
  const [travellers, setTravellers] = useState<Record<string, Traveller>>({});
  const [phone, setPhone] = useState('');
  const [ticket, setTicket] = useState<Ticket | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    api<{ name: string }>(base).then(o => (setOperator(o.name), (document.title = `${o.name} · Book bus tickets`)), () => setError('This booking link is not valid.'));
    api<StopRow[]>(`${base}/stops`).then(setStops, () => {});
  }, [base]);

  const stopName = (id: string) => stops.find(s => String(s.id) === id);
  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError('');
    try {
      await fn();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const search = (e: FormEvent) => {
    e.preventDefault();
    if (query.from === query.to) return setError('Boarding and destination must be different.');
    run(async () => {
      setTrip(null);
      setResults(await api<Result[]>(`${base}/search?${new URLSearchParams(query)}`));
    });
  };

  const openTrip = (r: Result) =>
    run(async () => {
      const map = await api<{ seats: Seat[]; fixtures: Fixture[] }>(`${base}/trips/${r.trip_id}/seats?from=${r.from_seq}&to=${r.to_seq}`);
      setSeats(map.seats);
      setFixtures(map.fixtures);
      setPicked([]);
      setHold(null);
      setTrip(r);
    });

  const toggle = (s: Seat) => {
    if (s.state !== 'available') return;
    setPicked(p => (p.includes(s.id) ? p.filter(x => x !== s.id) : p.length >= 6 ? p : [...p, s.id]));
  };

  const holdSeats = () =>
    run(async () => {
      const h = await api<Hold>(`${base}/holds`, { method: 'POST', body: { tripId: trip!.trip_id, fromSeq: trip!.from_seq, toSeq: trip!.to_seq, seatIds: picked } });
      setTravellers(Object.fromEntries(picked.map(id => [id, travellers[id] ?? { name: '', age: '', gender: womenOnly(seats.find(s => s.id === id)) ? 'F' : 'M' }])));
      setHold(h);
    });

  const showTicket = async (pnr: string, contact: string) => setTicket(await api<Ticket>(`${base}/bookings/${pnr}?phone=${contact}`));

  async function awaitPayment(orderId: string) {
    for (let i = 0; i < 40; i++) {
      const s = await api<{ status: string; pnr: string | null }>(`${base}/payments/${orderId}`);
      if (s.status === 'paid' && s.pnr) return showTicket(s.pnr, phone);
      if (s.status === 'refund_required') throw new Error('Your seats were released before payment arrived. The amount will be refunded in 5 to 7 days.');
      await wait(1500);
    }
    throw new Error('We have not received your payment yet. If money was deducted, use Find ticket in a few minutes.');
  }

  const pay = (e: FormEvent) => {
    e.preventDefault();
    run(async () => {
      const passengers = picked.map(id => ({ seatId: id, name: travellers[id].name.trim(), age: Number(travellers[id].age), gender: travellers[id].gender }));
      const order = await api<Order>(`${base}/payments`, { method: 'POST', body: { holdId: hold!.holdId, contactPhone: phone, passengers } });
      await loadRazorpay();
      await new Promise<void>((resolve, reject) => {
        new window.Razorpay!({
          key: order.keyId,
          order_id: order.orderId,
          amount: order.amountPaise,
          currency: 'INR',
          name: operator,
          description: `${trip!.route}, ${picked.join(', ')}`,
          prefill: { contact: phone },
          handler: () => awaitPayment(order.orderId).then(resolve, reject),
          modal: { ondismiss: () => reject(new Error('Payment was cancelled. Your seats stay held until the timer runs out.')) },
        }).open();
      });
    });
  };

  const find = (e: FormEvent) => {
    e.preventDefault();
    const data = new FormData(e.target as HTMLFormElement);
    run(() => showTicket(String(data.get('pnr')).trim().toUpperCase(), String(data.get('phone')).trim()));
  };

  const restart = () => (setTicket(null), setTrip(null), setHold(null), setResults(null), setPicked([]), setTab('book'));
  const pickedSeats = seats.filter(s => picked.includes(s.id));
  const openFares = [...new Set(seats.filter(s => s.state === 'available' && s.farePaise !== null).map(s => s.farePaise))];
  const oneFare = openFares.length === 1;
  const total = pickedSeats.reduce((sum, s) => sum + (s.farePaise ?? 0), 0);
  const from = stopName(query.from);
  const to = stopName(query.to);

  return (
    <div className="site">
      <header className="site-bar">
        <button className="site-brand" onClick={restart}><Logo size={30} />{operator || 'Book a bus'}</button>
        <nav className="site-tabs" aria-label="Site">
          <button aria-current={tab === 'book' && !ticket ? 'page' : undefined} onClick={restart}>Book</button>
          <button aria-current={tab === 'find' || ticket ? 'page' : undefined} onClick={() => (setTicket(null), setTab('find'), setError(''))}>Find ticket</button>
        </nav>
      </header>

      <main className="site-main">
        {error && <p className="notice error" role="alert">{error}</p>}

        {ticket ? (
          <TicketView ticket={ticket} operator={operator} onDone={restart} />
        ) : tab === 'find' ? (
          <form className="site-card" onSubmit={find}>
            <h1>Find your ticket</h1>
            <label>PNR<input name="pnr" required minLength={8} maxLength={8} autoCapitalize="characters" placeholder="8 characters" /></label>
            <label>Mobile number used for booking<input name="phone" required inputMode="numeric" pattern="[6-9][0-9]{9}" maxLength={10} /></label>
            <button className="primary" disabled={busy}>Show ticket</button>
          </form>
        ) : hold && trip ? (
          <form className="site-card" onSubmit={pay}>
            <button type="button" className="link back" onClick={() => setHold(null)}>← Change seats</button>
            <h1>Passenger details</h1>
            <p className="muted">{trip.route} · {longDate(trip.boards_at)} · boards {time(trip.boards_at)} at {from?.name}. Seats held until {time(hold.expiresAt)}.</p>
            {picked.map(id => {
              const t = travellers[id];
              const ladies = womenOnly(seats.find(s => s.id === id));
              const set = (patch: Partial<Traveller>) => setTravellers(all => ({ ...all, [id]: { ...all[id], ...patch } }));
              return (
                <fieldset key={id} className="traveller">
                  <legend>Seat {id}{ladies ? ' · women only' : ''}</legend>
                  <label className="grow">Full name<input value={t.name} onChange={e => set({ name: e.target.value })} required maxLength={80} autoComplete="name" /></label>
                  <label>Age<input value={t.age} onChange={e => set({ age: e.target.value.replace(/\D/g, '') })} required inputMode="numeric" maxLength={3} /></label>
                  <div className="gender-field">Gender
                    <div className="segmented" role="radiogroup" aria-label={`Gender for seat ${id}`}>
                      {(ladies ? ['F'] : ['M', 'F', 'O']).map(g => (
                        <label key={g}><input type="radio" name={`gender-${id}`} value={g} checked={t.gender === g} onChange={() => set({ gender: g as Traveller['gender'] })} />{({ M: 'Male', F: 'Female', O: 'Other' } as Record<string, string>)[g]}</label>
                      ))}
                    </div>
                  </div>
                </fieldset>
              );
            })}
            <label>Mobile number for ticket and updates<input value={phone} onChange={e => setPhone(e.target.value.replace(/\D/g, ''))} required inputMode="numeric" pattern="[6-9][0-9]{9}" maxLength={10} autoComplete="tel-national" /></label>
            <button className="primary" disabled={busy}>{busy ? 'Processing payment…' : `Pay ${rupees(hold.amountPaise)}`}</button>
          </form>
        ) : trip ? (
          <div className="site-card">
            <button className="link back" onClick={() => setTrip(null)}>← All buses</button>
            <h1>Choose seats</h1>
            <p className="muted">{trip.bus} · {from?.name} {time(trip.boards_at)} → {to?.name} {time(trip.arrives_at)}</p>
            <div className="seat-area">
            <SeatDecks
              seats={seats}
              fixtures={fixtures}
              view={s => ({
                className: `${s.state} ${s.ladiesOnly ? 'ladies' : ''} ${s.bookedGender === 'F' ? 'female' : ''} ${picked.includes(s.id) ? 'picked' : ''}`,
                disabled: s.state !== 'available',
                pressed: picked.includes(s.id),
                label: `Seat ${s.id}, ${s.type.replace('_', ' ')}${s.ladiesOnly ? ', women only' : ''}, ${s.state === 'available' ? rupees(s.farePaise ?? 0) : s.bookedGender === 'F' ? 'sold to a woman' : 'sold'}`,
                sub: !oneFare && s.state === 'available' && s.farePaise !== null ? <small>{rupees(s.farePaise)}</small> : null,
                onClick: () => toggle(s),
              })}
            />
            <aside className="seat-side">
            {oneFare && <p className="fare-note">All seats <strong>{rupees(openFares[0]!)}</strong></p>}
            <ul className="legend">
              <li><i className="available" />Available</li>
              <li><i className="picked" />Selected</li>
              <li><i className="booked" />Sold</li>
              <li><i className="female" />Sold to a woman</li>
              <li><i className="ladies" />Women only</li>
            </ul>
            <div className="site-total">
              {picked.length ? <span><small>{picked.length === 1 ? 'Seat' : `${picked.length} seats:`} {picked.join(', ')}</small><strong>{rupees(total)}</strong></span> : <span className="muted">Pick up to 6 seats</span>}
              <button className="primary" disabled={!picked.length || busy} onClick={holdSeats}>Continue</button>
            </div>
            </aside>
            </div>
          </div>
        ) : (
          <>
            <div className="hero">
              <h1>Where are you travelling?</h1>
              <p>Pick your seat, pay online and get your ticket on your phone.</p>
            </div>
            <form className="site-card site-search" onSubmit={search}>
              <Glow />
              <label>From
                <select value={query.from} onChange={e => setQuery(q => ({ ...q, from: e.target.value }))} required>
                  <option value="">Boarding point</option>
                  {stops.map(s => <option key={s.id} value={s.id}>{stops.filter(x => x.city === s.city).length > 1 ? `${s.city} · ${s.name}` : s.city}</option>)}
                </select>
                <span className="hint">{from?.name ?? 'Choose a stop'}</span>
              </label>
              <label>To
                <select value={query.to} onChange={e => setQuery(q => ({ ...q, to: e.target.value }))} required>
                  <option value="">Destination</option>
                  {stops.map(s => <option key={s.id} value={s.id}>{stops.filter(x => x.city === s.city).length > 1 ? `${s.city} · ${s.name}` : s.city}</option>)}
                </select>
                <span className="hint">{to?.name ?? 'Choose a stop'}</span>
              </label>
              <label className="date-field">Date
                <span className="value">{new Date(query.date).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })}</span>
                <span className="hint">{new Date(query.date).toLocaleDateString('en-IN', { weekday: 'long' })}</span>
                <input type="date" aria-label="Travel date" value={query.date} min={today()} onChange={e => setQuery(q => ({ ...q, date: e.target.value }))} required /></label>
              <button className={results ? 'secondary' : 'primary'} disabled={busy}>{results ? 'Modify search' : 'Search buses'}</button>
            </form>

            {results && (
              <section className="results" aria-live="polite">
                {results.length ? <h2>{`${results.length} ${results.length === 1 ? 'bus' : 'buses'}, ${from?.city} to ${to?.city}, ${longDate(query.date)}`}</h2> : (
                  <div className="site-card empty-state">
                    <BusFront size={40} aria-hidden="true" />
                    <h3>No buses on {longDate(query.date)}</h3>
                    <p className="muted">Try another day for {from?.city} to {to?.city}.</p>
                  </div>
                )}
                {results.map(r => (
                  <article key={r.trip_id} className="site-card result clickable" onClick={() => !busy && openTrip(r)}>
                    <Glow />
                    <div className="result-main">
                      <p className="result-bus"><BusFront size={16} aria-hidden="true" /> {r.bus}</p>
                      <div className="result-legs">
                        <div className="end">
                          <span className="t">{time(r.boards_at)}</span>
                          <span className="date">{longDate(r.boards_at)}</span>
                          <span className="place">{from?.city} · {from?.name}</span>
                        </div>
                        <div className="mid"><span>{hours(r.boards_at, r.arrives_at)}</span><i /><span>Direct</span></div>
                        <div className="end to">
                          <span className="t">{time(r.arrives_at)}</span>
                          <span className="date">{longDate(r.arrives_at)}</span>
                          <span className="place">{to?.city} · {to?.name}</span>
                        </div>
                      </div>
                      {r.amenities.length > 0 && <p className="result-amen">{r.amenities.join(' · ')}</p>}
                    </div>
                    <div className="result-price">
                      {r.from_paise !== null && <><small>Starts at</small><strong>{rupees(r.from_paise)}</strong></>}
                      <button className="primary" disabled={busy}>View seats</button>
                    </div>
                  </article>
                ))}
              </section>
            )}
          </>
        )}
      </main>
    </div>
  );
}

function TicketView({ ticket, operator, onDone }: { ticket: Ticket; operator: string; onDone: () => void }) {
  return (
    <article className="site-card e-ticket">
      <p className="print-only">{operator} · e-ticket</p>
      <p className={`badge ${ticket.status}`}>{ticket.status === 'confirmed' ? 'Confirmed' : ticket.status.replace('_', ' ')}</p>
      <p className="eyebrow">PNR</p>
      <h1 className="pnr">{ticket.pnr}</h1>
      <div className="result-legs ticket-legs">
        <div className="end"><span className="t">{time(ticket.boards_at)}</span><span className="date">{longDate(ticket.boards_at)}</span><span className="place">{ticket.boarding}</span></div>
        <div className="mid"><span>{hours(ticket.boards_at, ticket.arrives_at)}</span><i /><span>{ticket.route}</span></div>
        <div className="end to"><span className="t">{time(ticket.arrives_at)}</span><span className="date">{longDate(ticket.arrives_at)}</span><span className="place">{ticket.drop}</span></div>
      </div>
      <dl className="e-ticket-grid">
        <dt>Paid</dt><dd>{rupees(ticket.total_paise)}{ticket.refund_paise ? `, refund ${rupees(ticket.refund_paise)}` : ''}</dd>
      </dl>
      <table>
        <thead><tr><th>Seat</th><th>Passenger</th><th>Status</th></tr></thead>
        <tbody>
          {ticket.passengers.map(p => (
            <tr key={p.seatId}><td><b>{p.seatId}</b></td><td>{p.name}<br /><span className="muted">{p.age} · {({ M: 'Male', F: 'Female', O: 'Other' } as Record<string, string>)[p.gender] ?? p.gender}</span></td><td><span className={`badge ${p.status}`}>{p.status === 'confirmed' ? 'Confirmed' : 'Cancelled'}</span></td></tr>
          ))}
        </tbody>
      </table>
      <p className="muted">Show this PNR and a photo ID when boarding. Arrive 15 minutes before departure.</p>
      <div className="site-total no-print">
        <button onClick={() => window.print()}>Print ticket</button>
        <button className="primary" onClick={onDone}>Book another</button>
      </div>
    </article>
  );
}
