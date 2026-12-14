import { useCallback, useEffect, useState } from 'react';
import { api, rupees, session, time } from './api';
import { ArrowLeft, ChevronRight } from 'lucide-react';
import { Counter } from './Counter';
import { Glow } from './Glow';

type Me = { name: string; commission_bp: number; operator_id: number };
type Operator = { id: number; name: string; logo_url: string | null; commission_bp: number };
type AgentBooking = { pnr: string; status: string; total_paise: number; refund_paise: number; contact_phone: string; created_at: string; departs_at: string; route: string; operator: string; seats: string | null };

const initials = (name: string) => name.split(/\s+/).filter(w => !/^travels?$/i.test(w)).slice(0, 2).map(w => w[0]).join('').toUpperCase();
const tints = ['#000099', '#1a7d20', '#b4530a', '#7a2e8e', '#0b6e7f', '#a1253a'];

function OperatorLogo({ op, small }: { op: Operator; small?: boolean }) {
  const cls = small ? 'op-logo small' : 'op-logo';
  return op.logo_url
    ? <img className={cls} src={op.logo_url} alt="" />
    : <span className={cls} style={{ background: tints[op.id % tints.length] }} aria-hidden="true">{initials(op.name)}</span>;
}

const day = (iso: string) => new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' });

export function AgentPortal({ page }: { page: 'book' | 'account' }) {
  const [me, setMe] = useState<Me | null>(null);
  const [bookings, setBookings] = useState<AgentBooking[]>([]);
  const [notice, setNotice] = useState('');
  const [operators, setOperators] = useState<Operator[]>([]);
  const [picked, setPicked] = useState(false);
  const multi = operators.length > 1;

  const refresh = useCallback(() => {
    api<Me>('/api/agent/me').then(setMe, e => setNotice(e.message));
    api<AgentBooking[]>('/api/agent/bookings').then(setBookings, () => {});
    api<Operator[]>('/api/agent/operators').then(setOperators, () => {});
  }, []);
  useEffect(refresh, [refresh]);

  async function cancel(pnr: string) {
    if (!confirm(`Cancel all seats on ${pnr}? The refund follows the cancellation policy.`)) return;
    try {
      const res = await api<{ refundPaise: number }>(`/api/agent/bookings/${pnr}/cancel`, { method: 'POST', body: {} });
      setNotice(`Cancelled ${pnr}. Passenger refund ${rupees(res.refundPaise)}.`);
      refresh();
    } catch (e) {
      setNotice((e as Error).message);
    }
  }

  async function pick(id: number) {
    try {
      if (id !== me?.operator_id) {
        session.set((await api<{ token: string }>('/api/agent/switch', { method: 'POST', body: { operatorId: id } })).token);
        setMe(null);
        refresh();
      }
      setPicked(true);
    } catch (e) {
      setNotice((e as Error).message);
    }
  }

  const current = operators.find(o => o.id === me?.operator_id);

  return (
    <>
      <div className="agent-strip">
        {multi && page === 'book' && picked && current && (
          <div className="operator-switch">
            <button className="link" onClick={() => setPicked(false)}><ArrowLeft size={16} aria-hidden="true" /> All operators</button>
            <OperatorLogo op={current} small />
            <b>{current.name}</b>
          </div>
        )}
        {me && <p className="agent-info"><b>{me.name}</b>{(!multi || picked || page !== 'book') && <span className="muted">{me.commission_bp / 100}% commission</span>}</p>}
      </div>
      {notice && <p className="notice" role="status" onClick={() => setNotice('')}>{notice}</p>}

      {page === 'book' ? (
        multi && !picked ? (
          <section className="operator-picker">
            <h2>Choose an operator</h2>
            <p className="muted">Pick the bus operator you want to book seats with.</p>
            <div className="operator-grid">
              {operators.map(o => (
                <button key={o.id} className="operator-card" onClick={() => pick(o.id)}>
                  <OperatorLogo op={o} />
                  <span className="op-text"><b>{o.name}</b><span className="muted">{o.commission_bp / 100}% commission</span></span>
                  <ChevronRight size={18} aria-hidden="true" />
                </button>
              ))}
            </div>
          </section>
        ) : (
          me && <Counter key={me.operator_id} agent={{ commissionBp: me.commission_bp, onBooked: refresh }} />
        )
      ) : (
        <div className="agent-account">
          <section className="card">
            <Glow />
            <h3>My bookings</h3>
            <div className="scroll">
              <table>
                <thead><tr><th>PNR</th>{multi && <th>Operator</th>}<th>Journey</th><th>Seats</th><th>Fare</th><th>Status</th><th></th></tr></thead>
                <tbody>
                  {bookings.map(b => (
                    <tr key={b.pnr}>
                      <td><b>{b.pnr}</b></td>
                      {multi && <td>{b.operator}</td>}
                      <td>{b.route}<br /><span className="muted">{day(b.departs_at)}, {time(b.departs_at)}</span></td>
                      <td>{b.seats ?? '—'}</td>
                      <td>{rupees(b.total_paise)}{b.refund_paise ? <><br /><span className="muted">refund {rupees(b.refund_paise)}</span></> : null}</td>
                      <td><span className={`badge ${b.status}`}>{b.status === 'confirmed' ? 'Confirmed' : 'Cancelled'}</span></td>
                      <td>{b.status === 'confirmed' && Date.parse(b.departs_at) > Date.now() && <button onClick={() => cancel(b.pnr)}>Cancel</button>}</td>
                    </tr>
                  ))}
                  {!bookings.length && <tr><td colSpan={multi ? 7 : 6} className="muted">No bookings yet.</td></tr>}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      )}
    </>
  );
}
