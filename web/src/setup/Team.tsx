import { Button } from '@/components/ui/button';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Pencil, Plus } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { api } from '../api';
import { useResource, type Notify } from './Setup';

type Role = 'owner' | 'manager' | 'clerk' | 'crew';
type StaffRow = { id: number; name: string; phone: string; email: string | null; role: Role; active: boolean; me: boolean };

const roles: Record<Role, string> = { owner: 'Owner', manager: 'Manager', clerk: 'Counter clerk', crew: 'Crew' };
const staffRoles = ['manager', 'clerk', 'crew'] as const;

export function Team({ notify }: { notify: Notify }) {
  const staff = useResource<StaffRow[]>('/api/staff');
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<Role>('clerk');
  const [editing, setEditing] = useState<{ person: StaffRow; email: string; role: Role } | null>(null);

  const act = async (fn: () => Promise<string>) => {
    try {
      notify(await fn());
      staff.reload();
    } catch (err) {
      notify((err as Error).message, 'error');
    }
  };

  const add = (e: FormEvent) => {
    e.preventDefault();
    act(async () => {
      await api('/api/staff', { method: 'POST', body: { name: name.trim(), phone, email, role } });
      setName('');
      setPhone('');
      setEmail('');
      return `Added ${name}. They sign in with ${phone} and your operator code.`;
    });
  };

  const save = (e: FormEvent) => {
    e.preventDefault();
    const { person, email, role } = editing!;
    act(async () => {
      await api(`/api/staff/${person.id}`, { method: 'PATCH', body: person.role === 'owner' ? { email } : { email, role } });
      setEditing(null);
      return `Saved ${person.name}.`;
    });
  };

  const setActive = (p: StaffRow) =>
    act(async () => {
      await api(`/api/staff/${p.id}`, { method: 'PATCH', body: { active: !p.active } });
      return p.active ? `${p.name} can no longer sign in.` : `${p.name} can sign in again.`;
    });

  return (
    <>
      <h2>Team</h2>
      <p className="muted">Managers can set up buses and agents. Counter clerks sell seats. Crew see the passenger list and mark boarding.</p>
      <div className="scroll">
        <table>
          <thead><tr><th>Name</th><th>Role</th><th>Mobile and email</th><th></th></tr></thead>
          <tbody>
            {staff.data?.map(p => (
              <tr key={p.id} className={p.active ? '' : 'muted'}>
                <td>{p.name}{p.me && ' (you)'}{!p.active && ' (blocked)'}</td>
                <td>{roles[p.role]}</td>
                <td>{p.phone}{p.email && <><br /><span className="muted">{p.email}</span></>}</td>
                <td className="actions">
                  <button className="link" onClick={() => setEditing({ person: p, email: p.email ?? '', role: p.role })} aria-label={`Edit ${p.name}`}><Pencil size={14} aria-hidden="true" /> Edit</button>
                  {p.role !== 'owner' && <button className="link" onClick={() => setActive(p)}>{p.active ? 'Block' : 'Unblock'}</button>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <Dialog open={!!editing} onOpenChange={open => !open && setEditing(null)}>
        <DialogContent className="sm:max-w-sm">
          <form onSubmit={save} className="flex flex-col gap-4">
            <DialogHeader>
              <DialogTitle>Edit {editing?.person.name}</DialogTitle>
              <DialogDescription>Login codes also go to this email when it is set.</DialogDescription>
            </DialogHeader>
            {editing?.person.role !== 'owner' && (
              <div className="flex flex-col gap-2">
                <Label htmlFor="staff-role">Role</Label>
                <select id="staff-role" value={editing?.role} onChange={e => setEditing(d => d && { ...d, role: e.target.value as Role })}>
                  {staffRoles.map(r => <option key={r} value={r}>{roles[r]}</option>)}
                </select>
              </div>
            )}
            <div className="flex flex-col gap-2">
              <Label htmlFor="staff-email">Email, for login codes (optional)</Label>
              <Input id="staff-email" type="email" autoFocus maxLength={120} value={editing?.email ?? ''} onChange={e => setEditing(d => d && { ...d, email: e.target.value })} />
            </div>
            <DialogFooter>
              <DialogClose asChild><Button type="button" variant="outline">Cancel</Button></DialogClose>
              <Button type="submit">Save</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <form className="card inline-form" onSubmit={add}>
        <h3 className="wide">Add a team member</h3>
        <label>Name<input value={name} onChange={e => setName(e.target.value)} required maxLength={80} /></label>
        <label>Role
          <select value={role} onChange={e => setRole(e.target.value as Role)}>
            {staffRoles.map(r => <option key={r} value={r}>{roles[r]}</option>)}
          </select>
        </label>
        <label>Mobile number<input value={phone} onChange={e => setPhone(e.target.value.replace(/\D/g, ''))} inputMode="numeric" pattern="[6-9][0-9]{9}" maxLength={10} required /></label>
        <label>Email, for login codes (optional)<input type="email" value={email} onChange={e => setEmail(e.target.value)} maxLength={120} /></label>
        <button className="primary narrow"><Plus size={16} aria-hidden="true" /> Add to team</button>
      </form>
    </>
  );
}
