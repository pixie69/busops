import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { ChevronLeft, ChevronRight, Printer, CalendarDays } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { api, channelName, rupees, session, time, today, type ManifestRow, type Route, type Seat, type Trip } from './api';
import { SeatDecks, type Fixture } from './SeatDecks';
import { Glow } from './Glow';

type Passenger = { name: string; age: string; gender: 'M' | 'F' | 'O' };
type Booked = { pnr: string; totalPaise: number; seats: string[]; commissionPaise?: number };
export type AgentMode = { commissionBp: number; onBooked: () => void };
const blank: Passenger = { name: '', age: '', gender: 'M' };
const womenOnly = (s?: Seat) => !!s && (!!s.ladies || s.ladiesOnly);
export const shiftDay = (d: string, days: number) => new Date(Date.parse(d) + days * 86_400_000).toISOString().slice(0, 10);
export const dayLabel = (d: string) =>
  d === today() ? 'Today' : d === shiftDay(today(), 1) ? 'Tomorrow' : new Date(`${d}T00:00`).toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'short' });
const when = (iso: string) => new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

export function Counter({ agent }: { agent?: AgentMode }) {
  const [date, setDate] = useState(today());
  const [trips, setTrips] = useState<Trip[]>([]);
  const [routes, setRoutes] = useState<Route[]>([]);
  const [tripId, setTripId] = useState<number | null>(null);
  const [from, setFrom] = useState(0);
  const [to, setTo] = useState(1);
  const [seats, setSeats] = useState<Seat[]>([]);
  const [fixtures, setFixtures] = useState<Fixture[]>([]);
  const [picked, setPicked] = useState<string[]>([]);
  const [passengers, setPassengers] = useState<Record<string, Passenger>>({});
  const [phone, setPhone] = useState('');
  const [view, setView] = useState<'chart' | 'manifest'>('chart');
  const [manifest, setManifest] = useState<ManifestRow[]>([]);
  const [booked, setBooked] = useState<Booked | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [inspect, setInspect] = useState<string | null>(null);
  const [price, setPrice] = useState<number | null>(null);
  const [blockFor, setBlockFor] = useState('');
  const [blockReason, setBlockReason] = useState('');
  const [releaseHours, setReleaseHours] = useState('');
  const canBlock = !agent && ['owner', 'manager'].includes(session.role() ?? '');
  const inspected = seats.find(s => s.id === inspect);

  const trip = trips.find(t => t.id === tripId);
  const stops = routes.find(r => r.id === trip?.route_id)?.stops ?? [];

  useEffect(() => {
    api<Route[]>('/api/routes').then(setRoutes).catch(e => setError(e.message));
  }, []);

  useEffect(() => {
    api<Trip[]>(`/api/trips?date=${date}`)
      .then(list => {
        setTrips(list);
        setTripId(id => (list.some(t => t.id === id) ? id : list[0]?.id ?? null));
      })
      .catch(e => setError(e.message));
  }, [date, booked]);

  useEffect(() => {
    setFrom(0);
    setTo(Math.max(stops.length - 1, 1));
  }, [tripId, stops.length]);

  const loadSeats = useCallback(async () => {
    if (!tripId || from >= to) return;
    const map = await api<{ seats: Seat[]; fixtures: Fixture[] }>(`/api/trips/${tripId}/seats?from=${from}&to=${to}`);
    setSeats(map.seats);
    setFixtures(map.fixtures);
    setPicked(p => p.filter(id => map.seats.find(s => s.id === id)?.state === 'available'));
  }, [tripId, from, to]);

  useEffect(() => {
    loadSeats().catch(e => setError(e.message));
    const timer = setInterval(() => loadSeats().catch(() => {}), 5000);
    return () => clearInterval(timer);
  }, [loadSeats]);

  useEffect(() => {
    if (view === 'manifest' && tripId) api<ManifestRow[]>(`/api/trips/${tripId}/manifest`).then(setManifest).catch(e => setError(e.message));
  }, [view, tripId, booked]);

  const prices = useMemo(() => {
    const counts = new Map<number, number>();
    for (const s of seats) if (s.state === 'available' && s.farePaise !== null) counts.set(s.farePaise, (counts.get(s.farePaise) ?? 0) + 1);
    return [...counts].sort((a, b) => a[0] - b[0]);
  }, [seats]);

  useEffect(() => setPrice(null), [tripId, from, to]);

  const counts = useMemo(() => {
    const c = { booked: 0, held: 0, blocked: 0, available: 0 };
    for (const s of seats) if (s.state in c) c[s.state as keyof typeof c]++;
    return c;
  }, [seats]);

  const total = useMemo(() => picked.reduce((sum, id) => sum + (seats.find(s => s.id === id)?.farePaise ?? 0), 0), [picked, seats]);
  const commission = agent ? Math.floor((total * agent.commissionBp) / 10_000) : 0;

  function toggle(seat: Seat) {
    setBooked(null);
    if (seat.state !== 'available') return setInspect(i => (i === seat.id ? null : seat.id));
    setInspect(null);
    setPicked(p => (p.includes(seat.id) ? p.filter(x => x !== seat.id) : p.length >= 6 ? p : [...p, seat.id]));
  }

  async function book(e: FormEvent) {
    e.preventDefault();
    if (!tripId) return;
    setBusy(true);
    setError('');
    let holdId: string | null = null;
    try {
      holdId = (await api<{ holdId: string }>('/api/holds', { method: 'POST', body: { tripId, fromSeq: from, toSeq: to, seatIds: picked } })).holdId;
      const list = picked.map(seatId => {
        const p = passengers[seatId] ?? blank;
        return { seatId, name: p.name.trim(), age: Number(p.age), gender: womenOnly(seats.find(s => s.id === seatId)) ? 'F' : p.gender };
      });
      setBooked(await api<Booked>(agent ? '/api/agent/bookings' : '/api/bookings', { method: 'POST', body: { holdId, contactPhone: phone, passengers: list } }));
      agent?.onBooked();
      setPicked([]);
      setPassengers({});
      setPhone('');
    } catch (err) {
      if (holdId) await api(`/api/holds/${holdId}`, { method: 'DELETE' }).catch(() => {});
      setError((err as Error).message);
    } finally {
      setBusy(false);
      loadSeats().catch(() => {});
    }
  }

  async function cancel(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const pnr = String(new FormData(e.currentTarget).get('pnr') ?? '').trim().toUpperCase();
    if (!pnr) return;
    setError('');
    try {
      const res = await api<{ refundPaise: number; cancelledSeats: string[] }>(`/api/bookings/${pnr}/cancel`, { method: 'POST', body: {} });
      setError(`Cancelled ${res.cancelledSeats.join(', ')} on ${pnr}. Refund ${rupees(res.refundPaise)}.`);
      setBooked(null);
      loadSeats().catch(() => {});
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function act(path: string, method: 'POST' | 'PUT', body: object, done: string) {
    setBusy(true);
    setError('');
    try {
      await api(path, { method, body });
      setError(done);
      return true;
    } catch (err) {
      setError((err as Error).message);
      return false;
    } finally {
      setBusy(false);
      loadSeats().catch(() => {});
      if (view === 'manifest' && tripId) api<ManifestRow[]>(`/api/trips/${tripId}/manifest`).then(setManifest).catch(() => {});
    }
  }

  async function block(e: FormEvent) {
    e.preventDefault();
    const body = { seatIds: picked, channel: blockFor || null, reason: blockReason.trim() || undefined, releaseHoursBefore: releaseHours ? Number(releaseHours) : undefined };
    if (await act(`/api/trips/${tripId}/blocks`, 'PUT', body, `${picked.join(', ')} ${blockFor ? `kept for ${channelName(blockFor)}` : 'blocked'}.`)) {
      setPicked([]);
      setBlockReason('');
    }
  }

  const release = (seatId: string) => act(`/api/trips/${tripId}/blocks/release`, 'POST', { seatIds: [seatId] }, `${seatId} released for sale.`).then(ok => ok && setInspect(null));
  const board = (pnr: string, seatId: string, boarded: boolean) =>
    act(`/api/trips/${tripId}/boarding`, 'POST', { pnr, seatIds: [seatId], boarded }, `${seatId} marked ${boarded ? 'boarded' : 'not boarded'}.`);

  const setPassenger = (seatId: string, patch: Partial<Passenger>) => setPassengers(p => ({ ...p, [seatId]: { ...(p[seatId] ?? blank), ...patch } }));

  return (
    <>
      <div className="subbar">
        <div className="day-nav">
          <Tooltip><TooltipTrigger asChild><button aria-label="Previous day" onClick={() => setDate(d => shiftDay(d, -1))}><ChevronLeft size={18} aria-hidden="true" /></button></TooltipTrigger><TooltipContent>Previous day</TooltipContent></Tooltip>
          <label className="date-pill"><CalendarDays size={16} aria-hidden="true" />{new Date(date).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })}<input type="date" aria-label="Travel date" value={date} onChange={e => e.target.value && setDate(e.target.value)} /></label>
          <Tooltip><TooltipTrigger asChild><button aria-label="Next day" onClick={() => setDate(d => shiftDay(d, 1))}><ChevronRight size={18} aria-hidden="true" /></button></TooltipTrigger><TooltipContent>Next day</TooltipContent></Tooltip>
          <span className="day-label">{dayLabel(date)}</span>
        </div>
        {!agent && (
          <form className="cancel" onSubmit={cancel}>
            <input name="pnr" placeholder="PNR to cancel" aria-label="PNR to cancel" maxLength={8} />
            <button>Cancel ticket</button>
          </form>
        )}
      </div>

      {error && <p className="notice" role="status" onClick={() => setError('')}>{error}</p>}

      <div className="layout">
        <aside className="trips" aria-label="Trips">
          <Glow />
          <div className="trips-head"><span>Departures</span><span>{trips.length}</span></div>
          {trips.length === 0 && <p className="muted empty">No trips on this date.</p>}
          {trips.map(t => {
            const pct = Math.round((t.sold / Math.max(t.seats, 1)) * 100);
            return (
              <button key={t.id} className={`trip ${t.id === tripId ? 'on' : ''}`} onClick={() => (setTripId(t.id), setPicked([]), setBooked(null), setInspect(null))}>
                <span className="when">{time(t.departs_at)}</span>
                <span className="route">{t.route}</span>
                <span className="muted">{t.bus} · {t.reg_no}</span>
                <span className="fill"><i style={{ width: `${pct}%` }} /></span>
                <span className="fill-text"><span>{pct}% full</span><span>{t.seats - t.sold} left</span></span>
              </button>
            );
          })}
        </aside>

        <section className="chart">
          <Glow />
          {!trip && <div className="empty"><p>{trips.length ? 'Pick a departure to see its seats.' : 'No departures on this date. Use the arrows to try another day.'}</p></div>}
          {trip && (
            <>
              <div className="chart-head">
                <div>
                  <h2>{trip.route}</h2>
                  <p className="muted">{time(trip.departs_at)} · {trip.bus} · {trip.reg_no}</p>
                </div>
                {!agent && (
                  <div className="tabs" role="tablist">
                    <button role="tab" aria-selected={view === 'chart'} onClick={() => setView('chart')}>Seat chart</button>
                    <button role="tab" aria-selected={view === 'manifest'} onClick={() => setView('manifest')}>Passenger chart</button>
                  </div>
                )}
              </div>
              <dl className="stats">
                <div><dt>Sold</dt><dd>{counts.booked}</dd></div>
                <div><dt>Being booked</dt><dd>{counts.held}</dd></div>
                <div><dt>{agent ? 'Not for sale' : 'Blocked'}</dt><dd>{counts.blocked}</dd></div>
                <div><dt>Vacant</dt><dd>{counts.available}</dd></div>
                <div><dt>Occupancy</dt><dd>{seats.length ? Math.round((counts.booked / seats.length) * 100) : 0}%</dd></div>
              </dl>
              <div className="toolbar">
                <label>Boarding
                  <select value={from} onChange={e => setFrom(Number(e.target.value))}>
                    {stops.slice(0, -1).map(s => <option key={s.seq} value={s.seq}>{s.city} · {s.name}</option>)}
                  </select>
                </label>
                <label>Drop
                  <select value={to} onChange={e => setTo(Number(e.target.value))}>
                    {stops.filter(s => s.seq > from).map(s => <option key={s.seq} value={s.seq}>{s.city} · {s.name}</option>)}
                  </select>
                </label>
              </div>

              {view === 'chart' ? (
                <>
                  {prices.length > 1 && (
                    <div className="chips" role="group" aria-label="Show vacant seats by fare">
                      <button aria-pressed={price === null} onClick={() => setPrice(null)}>All</button>
                      {prices.map(([p, n]) => (
                        <button key={p} aria-pressed={price === p} onClick={() => setPrice(c => (c === p ? null : p))}>{rupees(p)} <span>({n})</span></button>
                      ))}
                    </div>
                  )}
                  <SeatDecks
                    seats={seats}
                    fixtures={fixtures}
                    view={s => {
                      const boarded = s.tickets?.some(t => t.boardedAt);
                      const dim = price !== null && (s.state !== 'available' || s.farePaise !== price);
                      return {
                        className: `${s.state} ${s.ladiesOnly ? 'ladies' : ''} ${s.bookedGender === 'F' ? 'female' : ''} ${s.quota ? 'quota' : ''} ${dim ? 'dim' : ''} ${picked.includes(s.id) ? 'picked' : ''} ${inspect === s.id ? 'inspect' : ''}`,
                        disabled: agent ? s.state !== 'available' : s.state === 'unavailable',
                        pressed: picked.includes(s.id),
                        label: [
                          `Seat ${s.id}`, s.type.replace('_', ' '), s.state,
                          s.ladiesOnly && 'women only', s.bookedGender === 'F' && 'woman passenger', s.quota && `kept for ${channelName(s.quota)}`, boarded && 'boarded',
                          s.farePaise && rupees(s.farePaise),
                        ].filter(Boolean).join(', '),
                        sub: s.state === 'available' && s.farePaise !== null ? <small>{rupees(s.farePaise)}</small> : boarded ? <small>Boarded</small> : null,
                        onClick: () => toggle(s),
                      };
                    }}
                  />
                  <ul className="legend">
                    <li><i className="available" />Available</li>
                    <li><i className="picked" />Selected</li>
                    <li><i className="held" />Being booked</li>
                    <li><i className="booked" />Sold</li>
                    <li><i className="female" />Sold to a woman</li>
                    <li><i className="ladies" />Women only</li>
                    {!agent && <li><i className="blocked" />Blocked</li>}
                    <li><i className="quota" />{agent ? 'Kept for agents' : 'Kept for this channel'}</li>
                  </ul>
                </>
              ) : (
                <div className="scroll">
                  <table>
                    <thead><tr><th>Seat</th><th>Passenger</th><th>Boarding</th><th>Drop</th><th>Phone</th><th>PNR</th><th>Channel</th><th>Boarded</th></tr></thead>
                    <tbody>
                      {manifest.map(r => (
                        <tr key={r.pnr + r.seat_id}>
                          <td>{r.seat_id}</td><td>{r.passenger_name} · {r.age}{r.gender}</td><td>{r.boarding}</td><td>{r.drop}</td><td>{r.contact_phone}</td><td>{r.pnr}</td><td>{r.channel}</td>
                          <td>
                            <label className="check">
                              <input type="checkbox" checked={!!r.boarded_at} disabled={busy} onChange={e => board(r.pnr, r.seat_id, e.target.checked)} aria-label={`Seat ${r.seat_id} boarded`} />
                              {r.boarded_at ? time(r.boarded_at) : ''}
                            </label>
                          </td>
                        </tr>
                      ))}
                      {!manifest.length && <tr><td colSpan={8} className="muted">No passengers yet.</td></tr>}
                    </tbody>
                  </table>
                </div>
              )}
            </>
          )}
        </section>

        <aside className="booking">
          <Glow />
          {booked ? (
            <div className="ticket" role="status">
              <span className="tick" aria-hidden="true">✓</span>
              <span className="muted">Booked</span>
              <strong className="pnr">{booked.pnr}</strong>
              <span>Seats {booked.seats.join(', ')} · {rupees(booked.totalPaise)}</span>
              {booked.commissionPaise !== undefined && <span className="muted">Your commission {rupees(booked.commissionPaise)}</span>}
              <button className="primary" onClick={() => window.print()}><Printer size={16} aria-hidden="true" /> Print ticket</button>
              <button className="link" onClick={() => setBooked(null)}>New booking</button>
            </div>
          ) : inspected && picked.length === 0 ? (
            <div className="inspect-panel">
              <h3>Seat {inspected.id} <span className="muted">· {inspected.type.replace('_', ' ')}</span></h3>
              {inspected.state === 'held' && <p className="muted">Someone is booking this seat right now. It frees up if they don't finish within 10 minutes.</p>}
              {inspected.state === 'blocked' && (
                <>
                  <p>{inspected.block?.channel ? `Kept for ${channelName(inspected.block.channel)}` : 'Blocked for everyone'}{inspected.block?.reason ? ` · ${inspected.block.reason}` : ''}</p>
                  {inspected.block?.releaseAt && <p className="muted">Opens to everyone at {when(inspected.block.releaseAt)}.</p>}
                  {canBlock && <button disabled={busy} onClick={() => release(inspected.id)}>Release for sale</button>}
                </>
              )}
              {inspected.tickets?.map(t => (
                <dl key={t.pnr} className="seat-ticket">
                  <dt>Passenger</dt><dd>{t.name} · {t.age}{t.gender}</dd>
                  <dt>Phone</dt><dd><a href={`tel:${t.phone}`}>{t.phone}</a></dd>
                  <dt>PNR</dt><dd>{t.pnr}</dd>
                  <dt>Journey</dt><dd>{t.boarding} → {t.drop}</dd>
                  <dt>Booked</dt><dd>{t.bookedBy ?? channelName(t.channel)} · {when(t.bookedAt)}</dd>
                  <dt>Boarded</dt>
                  <dd>
                    <label className="check">
                      <input type="checkbox" checked={!!t.boardedAt} disabled={busy} onChange={e => board(t.pnr, inspected.id, e.target.checked)} />
                      {t.boardedAt ? time(t.boardedAt) : 'Not yet'}
                    </label>
                  </dd>
                </dl>
              ))}
              <button className="link" onClick={() => setInspect(null)}>Close</button>
            </div>
          ) : picked.length === 0 ? (
            <div className="empty">
              <svg viewBox="0 0 48 48" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" aria-hidden="true">
                <path d="M14 30V12a4 4 0 0 1 4-4h12a4 4 0 0 1 4 4v18M10 22v12h28V22M16 34v6M32 34v6" />
              </svg>
              <strong>No seats picked</strong>
              <p>Pick up to 6 seats on the chart to start a booking.{agent ? '' : ' Click a sold or blocked seat to see its details.'}</p>
            </div>
          ) : (
            <form onSubmit={book}>
              <div className="booking-head">
                <h3>New booking</h3>
                <span className="muted">{picked.length} seat{picked.length > 1 ? 's' : ''}</span>
              </div>
              {picked.map(id => (
                <fieldset key={id}>
                  <legend>Seat {id}{womenOnly(seats.find(s => s.id === id)) ? ' · women only' : ''}</legend>
                  <input aria-label={`Name for seat ${id}`} placeholder="Passenger name" value={passengers[id]?.name ?? ''} onChange={e => setPassenger(id, { name: e.target.value })} required />
                  <div className="row">
                    <input aria-label={`Age for seat ${id}`} placeholder="Age" inputMode="numeric" maxLength={3} value={passengers[id]?.age ?? ''} onChange={e => setPassenger(id, { age: e.target.value.replace(/\D/g, '') })} required />
                    {womenOnly(seats.find(s => s.id === id)) ? (
                      <select aria-label={`Gender for seat ${id}`} value="F" disabled><option value="F">Female</option></select>
                    ) : (
                      <select aria-label={`Gender for seat ${id}`} value={passengers[id]?.gender ?? 'M'} onChange={e => setPassenger(id, { gender: e.target.value as Passenger['gender'] })}>
                        <option value="M">Male</option><option value="F">Female</option><option value="O">Other</option>
                      </select>
                    )}
                  </div>
                </fieldset>
              ))}
              <label htmlFor="contact">Contact mobile</label>
              <input id="contact" inputMode="numeric" maxLength={10} value={phone} onChange={e => setPhone(e.target.value.replace(/\D/g, ''))} required />
              <div className="total"><span className="muted">Total fare</span><strong>{rupees(total)}</strong></div>
              {agent && <p className="muted">Your commission {rupees(commission)}.</p>}
              <button className="primary" disabled={busy}>{busy ? 'Booking…' : `Confirm booking`}</button>
            </form>
          )}
          {canBlock && picked.length > 0 && !booked && (
            <form className="block-form" onSubmit={block}>
              <h3>Or block {picked.length > 1 ? 'these seats' : 'this seat'}</h3>
              <label>Who can still sell it
                <select value={blockFor} onChange={e => setBlockFor(e.target.value)}>
                  <option value="">Nobody (blocked)</option>
                  <option value="counter">Counter only</option>
                  <option value="online">Website only</option>
                  <option value="agent">Agents only</option>
                  <option value="ota">OTAs only</option>
                </select>
              </label>
              <label>Reason<input value={blockReason} onChange={e => setBlockReason(e.target.value)} maxLength={120} placeholder="Optional" /></label>
              <label>Open to everyone
                <select value={releaseHours} onChange={e => setReleaseHours(e.target.value)}>
                  <option value="">Only when released by hand</option>
                  {[1, 2, 4, 6, 12, 24, 48].map(h => <option key={h} value={h}>{h} hour{h > 1 ? 's' : ''} before departure</option>)}
                </select>
              </label>
              <button disabled={busy}>{blockFor ? `Keep for ${channelName(blockFor)}` : 'Block'}</button>
            </form>
          )}
        </aside>
      </div>
    </>
  );
}
