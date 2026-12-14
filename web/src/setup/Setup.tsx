import { toast } from 'sonner';
import { useCallback, useEffect, useState } from 'react';
import { BusFront, Plug, UserCog, Users } from 'lucide-react';
import { api, session } from '../api';
import { Buses } from './Buses';
import { Agents } from './Agents';
import { Team } from './Team';
import { Otas } from './Otas';
import { Glow } from '../Glow';

export function useResource<T>(path: string | null) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState('');
  const reload = useCallback(() => {
    if (!path) return setData(null);
    api<T>(path).then(setData, e => setError(e.message));
  }, [path]);
  useEffect(reload, [reload]);
  return { data, error, reload };
}

export type Notify = (message: string, tone?: 'ok' | 'error') => void;

export type SetupStatus = { buses: number; stops: number; routes: number; fares: number; schedules: number };

const sections = [
  ['buses', 'Buses', Buses, BusFront],
  ['agents', 'Agents', Agents, Users],
  ['team', 'Team', Team, UserCog],
  ['otas', 'OTA connections', Otas, Plug],
] as const;

type Key = (typeof sections)[number][0];

export const setupDone = (s: SetupStatus) => s.buses > 0 && s.routes > 0 && s.fares > 0 && s.schedules > 0;

export function Setup({ onChange }: { onChange?: () => void }) {
  const status = useResource<SetupStatus>('/api/setup/status');
  const [active, setActive] = useState<Key>('buses');
  const notify: Notify = (message, tone = 'ok') => {
    if (tone === 'error') return void toast.error(message);
    toast.success(message);
    status.reload();
    onChange?.();
  };

  const shown = sections.filter(([key]) => (key !== 'otas' || session.openedByTeam()) && (key !== 'team' || session.role() === 'owner'));
  const Section = shown.find(([key]) => key === active)![2];

  return (
    <div className="setup">
      <nav className="side" aria-label="Manage">
        <Glow />
        {shown.map(([key, name, , Icon]) => (
          <button key={key} aria-current={active === key ? 'page' : undefined} onClick={() => setActive(key)}>
            <Icon size={18} aria-hidden="true" />
            {name}
          </button>
        ))}
        <p className="hint">Each bus keeps its own seat layout, routes and stops, fares and schedule.</p>
      </nav>
      <section className="setup-body">
        <Glow />
        <Section notify={notify} />
      </section>
    </div>
  );
}
