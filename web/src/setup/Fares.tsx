import { Choice } from '@/components/Choice';
import { Check } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api, seatTypes, type Bus, type Fare, type Route } from '../api';
import { useResource, type Notify } from './Setup';

type Grid = Record<string, string>;
const key = (from: number, to: number, type: string) => `${from}-${to}-${type}`;

export function Fares({ busId, notify }: { busId: number; notify: Notify }) {
  const all = useResource<Route[]>('/api/routes');
  const routes = { data: all.data?.filter(r => r.bus_id === busId) ?? null };
  const buses = useResource<Bus[]>('/api/buses');
  const bus = buses.data?.find(b => b.id === busId);
  const types = seatTypes.filter(([t]) => bus?.layout.some(s => s.type === t));
  const [routeId, setRouteId] = useState<number | null>(null);
  const saved = useResource<Fare[]>(routeId ? `/api/routes/${routeId}/fares` : null);
  const [grid, setGrid] = useState<Grid>({});
  const [legs, setLegs] = useState<Grid>({});

  useEffect(() => {
    if (!routeId && routes.data?.length) setRouteId(routes.data[0].id);
  }, [routes.data, routeId]);

  useEffect(() => {
    setGrid(Object.fromEntries((saved.data ?? []).map(f => [key(f.fromSeq, f.toSeq, f.seatType), String(f.amountPaise / 100)])));
    setLegs({});
  }, [saved.data]);

  const route = routes.data?.find(r => r.id === routeId);
  const stops = route?.stops ?? [];
  const pairs = stops.flatMap(a => stops.filter(b => b.seq > a.seq).map(b => [a, b] as const));

  function fillFromLegs() {
    const next = { ...grid };
    for (const [type] of types) {
      for (const [a, b] of pairs) {
        const parts = stops.slice(a.seq, b.seq).map(s => legs[`${s.seq}-${type}`]);
        if (parts.every(p => p && !Number.isNaN(Number(p)))) next[key(a.seq, b.seq, type)] = String(parts.reduce((sum, p) => sum + Number(p), 0));
      }
    }
    setGrid(next);
  }

  async function save() {
    const fares = Object.entries(grid)
      .filter(([k, v]) => v.trim() !== '' && types.some(([t]) => k.endsWith(`-${t}`)))
      .map(([k, v]) => {
        const [fromSeq, toSeq, seatType] = k.split('-');
        return { fromSeq: Number(fromSeq), toSeq: Number(toSeq), seatType, amountPaise: Math.round(Number(v) * 100) };
      });
    if (fares.some(f => Number.isNaN(f.amountPaise))) return notify('Fares must be numbers.', 'error');
    if (!fares.length) return notify('Enter at least one fare.', 'error');
    try {
      await api(`/api/routes/${routeId}/fares`, { method: 'PUT', body: { fares } });
      notify(`Saved ${fares.length} fares for ${route?.name}.`);
      saved.reload();
    } catch (err) {
      notify((err as Error).message, 'error');
    }
  }

  if (routes.data?.length === 0) return <p className="muted">Add a route for this bus first.</p>;

  return (
    <>
      <label className="narrow-field">Route
        <Choice value={routeId ? String(routeId) : ''} onChange={v => setRouteId(Number(v))} placeholder="Choose a route" options={routes.data?.map(r => ({ value: String(r.id), label: r.name })) ?? []} />
      </label>

      {stops.length > 2 && (
        <div className="card">
          <h3>Quick fill from leg fares</h3>
          <p className="muted">Enter the fare for each leg, and every journey becomes the sum of its legs. You can still edit any cell below.</p>
          <div className="scroll">
            <table className="fare-table">
              <thead><tr><th>Leg</th>{types.map(([t, label]) => <th key={t}>{label}, ₹</th>)}</tr></thead>
              <tbody>
                {stops.slice(0, -1).map(s => (
                  <tr key={s.seq}>
                    <td>{s.city} → {stops[s.seq + 1].city}</td>
                    {types.map(([t, label]) => (
                      <td key={t}><input aria-label={`${label} fare from ${s.city} to ${stops[s.seq + 1].city}`} inputMode="decimal" value={legs[`${s.seq}-${t}`] ?? ''} onChange={e => setLegs(l => ({ ...l, [`${s.seq}-${t}`]: e.target.value }))} /></td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <button type="button" onClick={fillFromLegs}>Fill all journeys</button>
        </div>
      )}

      <div className="card">
        <h3>Fare per journey</h3>
        <p className="muted">Leave a cell empty if that seat type isn't sold on the journey.</p>
        <div className="scroll">
          <table className="fare-table">
            <thead><tr><th>Journey</th>{types.map(([t, label]) => <th key={t}>{label}, ₹</th>)}</tr></thead>
            <tbody>
              {pairs.map(([a, b]) => (
                <tr key={`${a.seq}-${b.seq}`}>
                  <td>{a.city} → {b.city}</td>
                  {types.map(([t, label]) => {
                    const k = key(a.seq, b.seq, t);
                    return <td key={t}><input aria-label={`${label} fare from ${a.city} to ${b.city}`} inputMode="decimal" value={grid[k] ?? ''} onChange={e => setGrid(g => ({ ...g, [k]: e.target.value }))} /></td>;
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <button className="primary narrow" onClick={save}><Check size={16} aria-hidden="true" /> Save fares</button>
      </div>
    </>
  );
}
