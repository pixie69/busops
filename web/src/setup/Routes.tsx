import { ArrowLeftRight, Check, Copy, Plus } from 'lucide-react';
import { useRef, useState, type FormEvent } from 'react';
import { api, type Bus, type Fare, type Route } from '../api';
import { useResource, type Notify } from './Setup';

type Row = { city: string; name: string; hours: string; minutes: string };
type Source = { route: Route; reverse: boolean };
const emptyRow: Row = { city: '', name: '', hours: '', minutes: '' };
const blank = (): Row[] => [{ ...emptyRow, hours: '0', minutes: '0' }, emptyRow];
const same = (a: { city: string; name: string }, b: { city: string; name: string }) =>
  a.city.trim().toLowerCase() === b.city.trim().toLowerCase() && a.name.trim().toLowerCase() === b.name.trim().toLowerCase();
export const duration = (min: number) => (min === 0 ? 'Departure' : `+${Math.floor(min / 60)}h ${String(min % 60).padStart(2, '0')}m`);

export function Routes({ busId, notify }: { busId: number; notify: Notify }) {
  const routes = useResource<Route[]>('/api/routes');
  const buses = useResource<Bus[]>('/api/buses');
  const [name, setName] = useState('');
  const [rows, setRows] = useState<Row[]>(blank);
  const [source, setSource] = useState<Source | null>(null);
  const form = useRef<HTMLFormElement>(null);
  const mine = routes.data?.filter(r => r.bus_id === busId) ?? [];
  const others = routes.data?.filter(r => r.bus_id !== busId) ?? [];
  const busName = (id: number | null) => buses.data?.find(b => b.id === id)?.name ?? 'Unassigned';

  const update = (i: number, patch: Partial<Row>) => setRows(r => r.map((row, j) => (j === i ? { ...row, ...patch } : row)));

  function copy(route: Route, reverse = false) {
    const total = route.stops[route.stops.length - 1].offsetMin;
    const stops = reverse ? [...route.stops].reverse().map(s => ({ ...s, offsetMin: total - s.offsetMin })) : route.stops;
    setSource({ route, reverse });
    setName(reverse ? `${stops[0].city} to ${stops[stops.length - 1].city}` : route.name);
    setRows(stops.map(s => ({ city: s.city, name: s.name, hours: String(Math.floor(s.offsetMin / 60)), minutes: String(s.offsetMin % 60) })));
    form.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function reset() {
    setSource(null);
    setName('');
    setRows(blank());
  }

  async function copiedFares(created: number) {
    if (!source) return 0;
    const from = source.reverse ? [...source.route.stops].reverse() : source.route.stops;
    if (from.length !== rows.length || !from.every((s, i) => same(s, rows[i]))) return 0;
    const last = from.length - 1;
    const fares = (await api<Fare[]>(`/api/routes/${source.route.id}/fares`)).map(f =>
      source.reverse ? { ...f, fromSeq: last - f.toSeq, toSeq: last - f.fromSeq } : f,
    );
    if (fares.length) await api(`/api/routes/${created}/fares`, { method: 'PUT', body: { fares } });
    return fares.length;
  }

  async function save(e: FormEvent) {
    e.preventDefault();
    try {
      const stops = rows.map((r, i) => ({ city: r.city.trim(), name: r.name.trim(), offsetMin: i === 0 ? 0 : Number(r.hours || 0) * 60 + Number(r.minutes || 0) }));
      const created = await api<{ id: number }>('/api/routes', { method: 'POST', body: { name: name.trim(), busId, stops } });
      const fares = await copiedFares(created.id);
      notify(fares ? `Added route ${name} with ${fares} fares copied.` : `Added route ${name}. Set its fares next.`);
      reset();
      routes.reload();
    } catch (err) {
      notify((err as Error).message, 'error');
    }
  }

  return (
    <>
      <div className="route-list">
        {mine.map(r => (
          <article key={r.id} className="card">
            <div className="route-head">
              <h3>{r.name}</h3>
              <button type="button" className="link" onClick={() => copy(r, true)} aria-label={`Add the return route of ${r.name}`}><ArrowLeftRight size={14} aria-hidden="true" /> Add return route</button>
            </div>
            <ol className="stops">
              {r.stops.map(s => <li key={s.seq}><span>{s.city} · {s.name}</span><span className="muted">{duration(s.offsetMin)}</span></li>)}
            </ol>
          </article>
        ))}
        {routes.data && !mine.length && <p className="muted">This bus has no route yet. Add one below, or copy one from another bus.</p>}
      </div>

      <form className="card" onSubmit={save} ref={form}>
        <h3>Add a route</h3>
        {others.length > 0 && (
          <label>Start from
            <select value={source && !source.reverse ? source.route.id : ''} onChange={e => { const r = others.find(x => x.id === Number(e.target.value)); r ? copy(r) : reset(); }}>
              <option value="">A blank route</option>
              {others.map(r => <option key={r.id} value={r.id}>Copy of {r.name} · {busName(r.bus_id)}</option>)}
            </select>
          </label>
        )}
        {source && (
          <p className="muted">
            <Copy size={14} aria-hidden="true" /> {source.reverse ? `Return of ${source.route.name}` : `Copied from ${source.route.name}`}. Change anything you need. If the stops stay the same, its fares are copied too.
          </p>
        )}
        <label>Route name<input value={name} onChange={e => setName(e.target.value)} placeholder="Chennai to Bengaluru" required /></label>
        <p className="muted">List stops in travel order, with the time each is reached after departure.</p>
        <div className="route-rows">
          {rows.map((r, i) => (
            <div key={i} className="route-row typed">
              <span className="step">{i + 1}</span>
              <input aria-label={`City of stop ${i + 1}`} placeholder="City" value={r.city} onChange={e => update(i, { city: e.target.value })} required maxLength={80} />
              <input aria-label={`Stop ${i + 1}`} placeholder="Boarding point" value={r.name} onChange={e => update(i, { name: e.target.value })} required maxLength={80} />
              {i === 0 ? (
                <span className="muted offset">Departure</span>
              ) : (
                <span className="offset">
                  <input aria-label={`Hours after departure for stop ${i + 1}`} inputMode="numeric" placeholder="h" value={r.hours} onChange={e => update(i, { hours: e.target.value.replace(/\D/g, '') })} required />
                  <input aria-label={`Minutes after departure for stop ${i + 1}`} inputMode="numeric" placeholder="min" maxLength={2} value={r.minutes} onChange={e => update(i, { minutes: e.target.value.replace(/\D/g, '') })} />
                </span>
              )}
              <button type="button" className="link" disabled={rows.length <= 2} onClick={() => setRows(rs => rs.filter((_, j) => j !== i))} aria-label={`Remove stop ${i + 1}`}>Remove</button>
            </div>
          ))}
        </div>
        <button type="button" onClick={() => setRows(r => [...r, emptyRow])}><Plus size={16} aria-hidden="true" /> Add stop</button>
        <button className="primary narrow"><Check size={16} aria-hidden="true" /> Save route</button>
      </form>
    </>
  );
}
