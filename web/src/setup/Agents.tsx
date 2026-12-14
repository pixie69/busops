import { Button } from '@/components/ui/button';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Pencil, Plus } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { api } from '../api';
import { useResource, type Notify } from './Setup';

type AgentRow = { id: number; name: string; phone: string; email: string | null; active: boolean; commission_bp: number; bookings_30d: number };

export function Agents({ notify }: { notify: Notify }) {
  const agents = useResource<AgentRow[]>('/api/agents');
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [commission, setCommission] = useState('10');
  const [editing, setEditing] = useState<{ agent: AgentRow; rate: string; email: string } | null>(null);

  const act = async (fn: () => Promise<string>) => {
    try {
      notify(await fn());
      agents.reload();
    } catch (err) {
      notify((err as Error).message, 'error');
    }
  };

  const add = (e: FormEvent) => {
    e.preventDefault();
    act(async () => {
      await api('/api/agents', { method: 'POST', body: { name: name.trim(), phone, email, commissionBp: Math.round(Number(commission) * 100) } });
      setName('');
      setPhone('');
      setEmail('');
      return `Added ${name}. They sign in with ${phone} and your operator code.`;
    });
  };

  const save = (e: FormEvent) => {
    e.preventDefault();
    const { agent, rate, email } = editing!;
    act(async () => {
      await api(`/api/agents/${agent.id}`, { method: 'PATCH', body: { commissionBp: Math.round(Number(rate) * 100), email } });
      setEditing(null);
      return `Saved ${agent.name}. New bookings earn ${Number(rate)}%.`;
    });
  };

  const setActive = (a: AgentRow) =>
    act(async () => {
      await api(`/api/agents/${a.id}`, { method: 'PATCH', body: { active: !a.active } });
      return a.active ? `${a.name} can no longer sign in.` : `${a.name} can sign in again.`;
    });

  return (
    <>
      <h2>Agents</h2>
      <p className="muted">Travel agents book your seats from their own sign-in. Each agent earns the commission you set here on every booking they make.</p>
      <div className="scroll">
        <table>
          <thead><tr><th>Agent</th><th>Mobile and email</th><th className="num">Commission</th><th className="num">Bookings, 30 days</th><th></th></tr></thead>
          <tbody>
            {agents.data?.map(a => (
              <tr key={a.id} className={a.active ? '' : 'muted'}>
                <td>{a.name}{!a.active && ' (blocked)'}</td>
                <td>{a.phone}{a.email && <><br /><span className="muted">{a.email}</span></>}</td>
                <td className="num">{a.commission_bp / 100}%</td>
                <td className="num">{a.bookings_30d}</td>
                <td className="actions">
                  <button className="link" onClick={() => setEditing({ agent: a, rate: String(a.commission_bp / 100), email: a.email ?? '' })} aria-label={`Edit ${a.name}`}><Pencil size={14} aria-hidden="true" /> Edit</button>
                  <button className="link" onClick={() => setActive(a)}>{a.active ? 'Block' : 'Unblock'}</button>
                </td>
              </tr>
            ))}
            {agents.data?.length === 0 && <tr><td colSpan={5} className="muted">No agents yet.</td></tr>}
          </tbody>
        </table>
      </div>

      <Dialog open={!!editing} onOpenChange={open => !open && setEditing(null)}>
        <DialogContent className="sm:max-w-sm">
          <form onSubmit={save} className="flex flex-col gap-4">
            <DialogHeader>
              <DialogTitle>Edit {editing?.agent.name}</DialogTitle>
              <DialogDescription>A new commission applies to new bookings. Past bookings keep the rate they were made at.</DialogDescription>
            </DialogHeader>
            <div className="flex flex-col gap-2">
              <Label htmlFor="rate">Commission, %</Label>
              <Input id="rate" autoFocus inputMode="decimal" value={editing?.rate ?? ''} onChange={e => setEditing(d => d && { ...d, rate: e.target.value.replace(/[^\d.]/g, '') })} required />
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor="agent-email">Email, for login codes (optional)</Label>
              <Input id="agent-email" type="email" maxLength={120} value={editing?.email ?? ''} onChange={e => setEditing(d => d && { ...d, email: e.target.value })} />
            </div>
            <DialogFooter>
              <DialogClose asChild><Button type="button" variant="outline">Cancel</Button></DialogClose>
              <Button type="submit">Save</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <form className="card inline-form" onSubmit={add}>
        <h3 className="wide">Add an agent</h3>
        <label>Agency name<input value={name} onChange={e => setName(e.target.value)} placeholder="Roadways Ticket Point" required maxLength={80} /></label>
        <label>Mobile number<input value={phone} onChange={e => setPhone(e.target.value.replace(/\D/g, ''))} inputMode="numeric" pattern="[6-9][0-9]{9}" maxLength={10} required /></label>
        <label>Email, for login codes (optional)<input type="email" value={email} onChange={e => setEmail(e.target.value)} maxLength={120} /></label>
        <label>Commission, %<input value={commission} onChange={e => setCommission(e.target.value.replace(/[^\d.]/g, ''))} inputMode="decimal" required /></label>
        <button className="primary narrow"><Plus size={16} aria-hidden="true" /> Add agent</button>
      </form>
    </>
  );
}
