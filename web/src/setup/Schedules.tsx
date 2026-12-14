import { Choice } from '@/components/Choice';
import { Plus } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { api, today, type Route, type Schedule } from '../api';
import { useResource, type Notify } from './Setup';

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const addDays = (iso: string, n: number) => new Date(Date.parse(iso) + n * 86_400_000).toISOString().slice(0, 10);

export function Schedules({ busId, notify }: { busId: number; notify: Notify }) {
  const allSchedules = useResource<Schedule[]>('/api/schedules');
  const allRoutes = useResource<Route[]>('/api/routes');
  const schedules = { data: allSchedules.data?.filter(s => s.bus_id === busId) ?? null, reload: allSchedules.reload };
  const routes = { data: allRoutes.data?.filter(r => r.bus_id === busId) ?? null };
  const [routeId, setRouteId] = useState('');
  const [departTime, setDepartTime] = useState('21:00');
  const [days, setDays] = useState([0, 1, 2, 3, 4, 5, 6]);
  const [range, setRange] = useState({ from: today(), to: addDays(today(), 29) });

  async function create(e: FormEvent) {
    e.preventDefault();
    if (!days.length) return notify('Pick at least one day.', 'error');
    try {
      await api('/api/schedules', { method: 'POST', body: { routeId: Number(routeId), busId, departTime, days } });
      notify('Schedule added. Generate its trips below.');
      schedules.reload();
    } catch (err) {
      notify((err as Error).message, 'error');
    }
  }

  async function generate(s: Schedule) {
    try {
      const res = await api<{ created: number }>(`/api/schedules/${s.id}/trips`, { method: 'POST', body: range });
      notify(res.created ? `Created ${res.created} trips for ${s.route} at ${s.depart_time}. They're on sale at the counter now.` : 'Those trips already exist.');
      schedules.reload();
    } catch (err) {
      notify((err as Error).message, 'error');
    }
  }

  return (
    <>
      <div className="card inline-form">
        <label>Generate trips from<input type="date" value={range.from} onChange={e => setRange(r => ({ ...r, from: e.target.value }))} /></label>
        <label>to<input type="date" value={range.to} min={range.from} onChange={e => setRange(r => ({ ...r, to: e.target.value }))} /></label>
      </div>
      <div className="scroll">
        <table>
          <thead><tr><th>Departs</th><th>Route</th><th>Runs on</th><th>Trips on sale</th><th></th></tr></thead>
          <tbody>
            {schedules.data?.map(s => (
              <tr key={s.id}>
                <td><strong>{s.depart_time}</strong></td>
                <td>{s.route}</td>
                <td>{s.days.length === 7 ? 'Daily' : s.days.map(d => DAYS[d]).join(', ')}</td>
                <td>{s.trips ? `${s.trips}, ${s.first_trip} to ${s.last_trip}` : <span className="muted">None</span>}</td>
                <td><button aria-label={`Generate trips for ${s.route} at ${s.depart_time}`} onClick={() => generate(s)}>Generate trips</button></td>
              </tr>
            ))}
            {schedules.data?.length === 0 && <tr><td colSpan={5} className="muted">No schedules for this bus yet.</td></tr>}
          </tbody>
        </table>
      </div>

      <form className="card" onSubmit={create}>
        <h3>Add a schedule</h3>
        <div className="fields">
          <label>Route
            <Choice value={routeId} onChange={setRouteId} placeholder="Choose a route" required options={routes.data?.map(r => ({ value: String(r.id), label: r.name })) ?? []} />
          </label>
          <label>Departure time<input type="time" value={departTime} onChange={e => setDepartTime(e.target.value)} required /></label>
        </div>
        <fieldset className="days">
          <legend>Runs on</legend>
          {DAYS.map((d, i) => (
            <label key={d} className="check">
              <input type="checkbox" checked={days.includes(i)} onChange={e => setDays(ds => (e.target.checked ? [...ds, i].sort() : ds.filter(x => x !== i)))} />
              {d}
            </label>
          ))}
        </fieldset>
        <button className="primary narrow"><Plus size={16} aria-hidden="true" /> Add schedule</button>
      </form>
    </>
  );
}
