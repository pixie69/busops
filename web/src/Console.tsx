import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { ArrowRight, Plus } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { api, teamConsole } from './api';
import { useResource } from './setup/Setup';

type OperatorRow = { id: number; code: string; name: string; owner_phone: string | null; buses: number; routes: number; schedules: number; agents: number; otas: number; bookings_week: number };

const blank = { name: '', code: '', ownerName: '', ownerPhone: '', ownerEmail: '' };

const setupState = (o: OperatorRow) => (o.schedules ? 'Live' : o.buses || o.routes ? 'Setting up' : 'Not started');

export function Console() {
  const operators = useResource<OperatorRow[]>('/api/platform/operators');
  const [form, setForm] = useState(blank);

  const open = async (o: OperatorRow) => {
    try {
      teamConsole.open((await api<{ token: string }>(`/api/platform/operators/${o.id}/open`, { method: 'POST' })).token, o.name);
      location.assign('/');
    } catch (err) {
      toast.error((err as Error).message);
    }
  };

  const add = async (e: FormEvent) => {
    e.preventDefault();
    try {
      await api('/api/platform/operators', { method: 'POST', body: form });
      toast.success(`Added ${form.name}`, { description: `The owner signs in with code "${form.code.toLowerCase()}" and ${form.ownerPhone}.` });
      setForm(blank);
      operators.reload();
    } catch (err) {
      toast.error((err as Error).message);
    }
  };

  const field = (key: keyof typeof blank) => ({ value: form[key], onChange: (e: { target: { value: string } }) => setForm({ ...form, [key]: key === 'ownerPhone' ? e.target.value.replace(/\D/g, '') : e.target.value }) });

  return (
    <div className="setup console">
      <section className="setup-body">
        <h2>Operators</h2>
        <p className="muted">Open an operator's account to set it up for them or connect their OTAs. Everything you do there is logged against your name.</p>
        {operators.error && <p className="notice error">{operators.error}</p>}
        <div className="scroll">
          <table>
            <thead><tr><th>Operator</th><th>Code</th><th>Owner</th><th>Setup</th><th className="num">Buses</th><th className="num">Routes</th><th className="num">Agents</th><th className="num">OTAs</th><th className="num">Bookings, 7 days</th><th></th></tr></thead>
            <tbody>
              {operators.data?.map(o => (
                <tr key={o.id}>
                  <td><b>{o.name}</b></td>
                  <td>{o.code}</td>
                  <td>{o.owner_phone ?? '–'}</td>
                  <td><span className={`badge ${setupState(o) === 'Live' ? 'confirmed' : setupState(o) === 'Setting up' ? 'progress' : 'idle'}`}>{setupState(o)}</span></td>
                  <td className="num">{o.buses}</td>
                  <td className="num">{o.routes}</td>
                  <td className="num">{o.agents}</td>
                  <td className="num">{o.otas}</td>
                  <td className="num">{o.bookings_week}</td>
                  <td className="actions"><Button variant="outline" size="sm" className="rounded-full" onClick={() => open(o)}>Open account <ArrowRight data-icon="inline-end" /></Button></td>
                </tr>
              ))}
              {operators.data?.length === 0 && <tr><td colSpan={10} className="muted">No operators yet. Add the first one below.</td></tr>}
            </tbody>
          </table>
        </div>

        <form className="card inline-form" onSubmit={add}>
          <h3 className="wide">Add an operator</h3>
          <label>Business name<input {...field('name')} placeholder="Kaveri Travels" required maxLength={80} /></label>
          <label>Operator code<input {...field('code')} placeholder="kaveri" pattern="[A-Za-z0-9\-]{2,30}" title="2 to 30 letters, numbers or dashes" required /></label>
          <label>Owner's name<input {...field('ownerName')} required maxLength={80} /></label>
          <label>Owner's mobile<input {...field('ownerPhone')} inputMode="numeric" pattern="[6-9][0-9]{9}" maxLength={10} required /></label>
          <label>Owner's email, for login codes (optional)<input {...field('ownerEmail')} type="email" maxLength={120} /></label>
          <button className="primary narrow"><Plus size={16} aria-hidden="true" /> Add operator</button>
        </form>
      </section>
    </div>
  );
}
