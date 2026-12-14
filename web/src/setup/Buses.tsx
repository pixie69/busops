import { ArrowLeft, ArrowRight, BusFront, Pencil, Plus } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { api, type Bus, type Route } from '../api';
import { SeatDecks } from '../SeatDecks';
import { draftFromBus, LayoutEditor, startDraft, summary, typeNames } from './LayoutEditor';
import { Routes } from './Routes';
import { Fares } from './Fares';
import { Schedules } from './Schedules';
import { useResource, type Notify } from './Setup';

const busSteps = [
  ['layout', 'Seat layout'],
  ['routes', 'Routes and stops'],
  ['fares', 'Fares'],
  ['schedule', 'Schedule'],
] as const;
type BusStep = (typeof busSteps)[number][0];

const commonAmenities = ['AC', 'Charging point', 'Water bottle', 'Blanket', 'Reading light', 'Wi-Fi', 'CCTV', 'GPS tracking'];
const defaultAmenities = ['AC', 'Charging point', 'Water bottle'];
const maxSeats = 80;

export function Buses({ notify }: { notify: Notify }) {
  const buses = useResource<Bus[]>('/api/buses');
  const routes = useResource<Route[]>('/api/routes');
  const [open, setOpen] = useState<number | 'new' | null>(null);
  const [step, setStep] = useState<BusStep>('layout');
  const [editing, setEditing] = useState(false);
  const notifyAll: Notify = (message, tone) => {
    notify(message, tone);
    if (tone !== 'error') routes.reload();
  };

  if (!buses.data) return <p className="muted">{buses.error || 'Loading…'}</p>;
  if (open === 'new' || !buses.data.length) {
    return (
      <BusForm
        notify={notify}
        onCancel={buses.data.length ? () => setOpen(null) : undefined}
        onAdded={id => (buses.reload(), setOpen(id), setStep('routes'))}
      />
    );
  }

  const bus = buses.data.find(b => b.id === open);
  if (!bus) {
    return (
      <>
        <div className="page-head">
          <h2>Buses</h2>
          <button className="primary" onClick={() => setOpen('new')}><Plus size={16} aria-hidden="true" /> Add bus</button>
        </div>
        <div className="bus-grid">
          {buses.data.map(b => {
            const own = routes.data?.filter(r => r.bus_id === b.id) ?? [];
            return (
              <button key={b.id} className="bus-card" onClick={() => (setOpen(b.id), setStep('layout'), setEditing(false))}>
                <span className="bus-card-icon" aria-hidden="true"><BusFront size={24} /></span>
                <b>{b.name}</b>
                <span className="muted">{b.reg_no} · {b.layout.length} seats</span>
                <span className={own.length ? 'bus-card-routes' : 'bus-card-routes muted'}>{own.length ? own.map(r => r.name).join(' · ') : 'No route yet'}</span>
              </button>
            );
          })}
          <button className="bus-card add" onClick={() => setOpen('new')}><Plus size={24} aria-hidden="true" /><b>Add bus</b><span className="muted">Seat layout, routes, fares and schedule</span></button>
        </div>
      </>
    );
  }

  const index = busSteps.findIndex(([k]) => k === step);
  const next = busSteps[index + 1];
  return (
    <>
      <button className="link back-link" onClick={() => setOpen(null)}><ArrowLeft size={16} aria-hidden="true" /> All buses</button>
      <h2>{bus.name} <span className="muted">· {bus.reg_no}</span></h2>
      <nav className="bus-steps" aria-label={`Settings for ${bus.name}`}>
        {busSteps.map(([k, label], i) => (
          <button key={k} aria-current={step === k ? 'step' : undefined} onClick={() => setStep(k)}><span className="step-no">{i + 1}</span>{label}</button>
        ))}
      </nav>
      {step === 'layout' && editing && <BusForm bus={bus} notify={notify} onCancel={() => setEditing(false)} onAdded={() => (buses.reload(), setEditing(false))} />}
      {step === 'layout' && !editing && (
        <div className="bus-view">
          <SeatDecks seats={bus.layout} fixtures={bus.fixtures} view={s => ({ className: 'available', disabled: true, label: `Seat ${s.id}, ${s.type.replace('_', ' ')}` })} />
          <BusFacts bus={bus} />
          <button className="narrow" onClick={() => setEditing(true)}><Pencil size={16} aria-hidden="true" /> Edit bus and seat layout</button>
        </div>
      )}
      {step === 'routes' && <Routes busId={bus.id} notify={notifyAll} />}
      {step === 'fares' && <Fares busId={bus.id} notify={notify} />}
      {step === 'schedule' && <Schedules busId={bus.id} notify={notify} />}
      {next && !editing && <div className="step-nav"><button className="primary" onClick={() => setStep(next[0])}>Next: {next[1]} <ArrowRight size={16} aria-hidden="true" /></button></div>}
    </>
  );
}

function BusForm({ bus, notify, onAdded, onCancel }: { bus?: Bus; notify: Notify; onAdded: (id: number) => void; onCancel?: () => void }) {
  const [regNo, setRegNo] = useState(bus?.reg_no ?? '');
  const [name, setName] = useState(bus?.name ?? '');
  const [amenities, setAmenities] = useState<string[]>(bus ? bus.amenities.filter(a => commonAmenities.includes(a)) : defaultAmenities);
  const [otherAmenities, setOtherAmenities] = useState(bus ? bus.amenities.filter(a => !commonAmenities.includes(a)).join(', ') : '');
  const [draft, setDraft] = useState(() => (bus ? draftFromBus(bus.layout, bus.fixtures) : startDraft()));
  const [busy, setBusy] = useState(false);
  const layout = draft.seats;
  const tooMany = layout.length > maxSeats;

  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const list = [...amenities, ...otherAmenities.split(',').map(a => a.trim()).filter(Boolean)];
      const body = { regNo: regNo.toUpperCase().replace(/\s/g, ''), name, layout, fixtures: draft.fixtures, amenities: list };
      const saved = await api<{ id: number }>(bus ? `/api/buses/${bus.id}` : '/api/buses', { method: bus ? 'PUT' : 'POST', body });
      notify(bus ? `Saved ${name}. Upcoming trips now use the new layout.` : `Added ${name} with ${layout.length} seats. Add its route next.`);
      onAdded(saved.id);
    } catch (err) {
      notify((err as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      {!bus && (
        <>
          {onCancel && <button className="link back-link" onClick={onCancel}><ArrowLeft size={16} aria-hidden="true" /> All buses</button>}
          <h2>Add bus</h2>
          <nav className="bus-steps" aria-label="New bus settings">
            {busSteps.map(([k, label], i) => (
              <button key={k} type="button" aria-current={k === 'layout' ? 'step' : undefined} disabled={k !== 'layout'} title={k === 'layout' ? undefined : 'Add the bus first'}><span className="step-no">{i + 1}</span>{label}</button>
            ))}
          </nav>
        </>
      )}
      <form className="card" onSubmit={save}>
        <h3>Bus details and seat layout</h3>
        <div className="fields">
          <label>Bus name<input value={name} onChange={e => setName(e.target.value)} placeholder="e.g. Volvo 9600 Sleeper" required /></label>
          <label>Registration number<input value={regNo} onChange={e => setRegNo(e.target.value)} placeholder="e.g. TN01AB1234" minLength={4} required /></label>
          <fieldset className="wide amenities">
            <legend>Amenities</legend>
            {commonAmenities.map(a => (
              <label key={a} className="check">
                <input type="checkbox" checked={amenities.includes(a)} onChange={e => setAmenities(l => (e.target.checked ? [...l, a] : l.filter(x => x !== a)))} />
                {a}
              </label>
            ))}
            <label className="other">Others, separated by commas<input value={otherAmenities} onChange={e => setOtherAmenities(e.target.value)} placeholder="e.g. Pillow, Snacks" /></label>
          </fieldset>
        </div>
        <LayoutEditor draft={draft} onChange={setDraft} />
        <div className="form-footer">
          <span className={tooMany ? 'over-limit' : undefined}>{tooMany ? `${layout.length} seats. A bus can have up to ${maxSeats}; make a deck shorter.` : summary(draft)}</span>
          {onCancel && <button type="button" onClick={onCancel}>Cancel</button>}
          <button id="add-bus" className="primary" disabled={busy || !layout.length || tooMany}>{busy ? 'Saving…' : bus ? 'Save changes' : 'Add bus and continue'}</button>
        </div>
      </form>
    </>
  );
}

function BusFacts({ bus }: { bus: Bus }) {
  const count = (test: (s: Bus['layout'][number]) => boolean) => bus.layout.filter(test).length;
  const toilets = bus.fixtures.filter(f => f.kind === 'toilet').length;
  const rows: [string, number][] = [
    ...Object.entries(typeNames).map(([type, name]) => [name, count(s => s.type === type)] as [string, number]),
    ['Lower deck', count(s => s.deck === 'lower')],
    ['Upper deck', count(s => s.deck === 'upper')],
    ['Kept for ladies', count(s => !!s.ladies)],
    ['Toilets', toilets],
    ['Emergency exits', bus.fixtures.length - toilets],
  ];
  return (
    <aside className="bus-facts">
      <p className="bus-total"><b>{bus.layout.length}</b> seats</p>
      <dl>
        {rows.filter(([, n]) => n).map(([label, n]) => (
          <div key={label}><dt>{label}</dt><dd>{n}</dd></div>
        ))}
      </dl>
      {!!bus.amenities.length && (
        <>
          <h4>Amenities</h4>
          <ul className="amenity-list">{bus.amenities.map(a => <li key={a}>{a}</li>)}</ul>
        </>
      )}
    </aside>
  );
}
