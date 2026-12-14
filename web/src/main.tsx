import { Toaster } from '@/components/ui/sonner';
import { TooltipProvider } from '@/components/ui/tooltip';
import { Progress } from '@/components/ui/progress';
import { StrictMode, useState } from 'react';
import { ArrowLeft, Building2, Eye, LayoutDashboard, ListChecks, LogOut, Rocket, SlidersHorizontal, Ticket, type LucideIcon } from 'lucide-react';
import { createRoot } from 'react-dom/client';
import { session, teamConsole } from './api';
import { Login } from './Login';
import { Counter } from './Counter';
import { Dashboard } from './Dashboard';
import { Setup, setupDone, useResource, type SetupStatus } from './setup/Setup';
import { Console } from './Console';
import { Passenger } from './Passenger';
import { AgentPortal } from './Agent';
import { Logo } from './Logo';
import './tailwind.css';

type Page = 'dashboard' | 'counter' | 'setup';

const pages: { key: Page; label: string; icon: LucideIcon; setup?: boolean }[] = [
  { key: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
  { key: 'counter', label: 'Counter', icon: Ticket },
  { key: 'setup', label: 'Manage', icon: SlidersHorizontal, setup: true },
];

function App() {
  const [token, setToken] = useState(session.get());
  const [page, setPage] = useState<Page>('dashboard');
  const [agentPage, setAgentPage] = useState<'book' | 'account'>('book');
  const role = token ? session.role() : null;
  const canSetup = ['owner', 'manager'].includes(role ?? '');
  const status = useResource<SetupStatus>(canSetup ? '/api/setup/status' : null);
  if (!token) return <Login onSignedIn={t => (session.set(t), setToken(t))} />;

  const opened = session.openedByTeam() && teamConsole.get();
  const signOut = () => (teamConsole.back(), session.set(null), setToken(null));
  const backToConsole = () => (teamConsole.back(), location.assign('/'));
  const go = (next: Page) => (setPage(next), status.reload());
  const stepsDone = status.data ? Object.values(status.data).filter(n => n > 0).length : 0;
  const stepsTotal = status.data ? Object.keys(status.data).length : 0;
  const staff = role !== 'agent' && role !== 'platform';

  return (
    <div className="shell app-shell">
      <aside className="rail">
        <span className="brand">
          <Logo />
          <strong>BusOps</strong>
        </span>
        {status.data && !setupDone(status.data) && (
          <button className="setup-progress" onClick={() => go('setup')}>
            <span><Rocket size={16} aria-hidden="true" /> Set up your account</span>
            <Progress value={(stepsDone / stepsTotal) * 100} aria-label="Setup progress" />
            <small>{stepsDone} of {stepsTotal} steps done</small>
          </button>
        )}
        <nav className="rail-nav" aria-label="Main">
          {staff ? (
            pages.filter(p => !p.setup || canSetup).map(({ key, label, icon: Icon }) => (
              <button key={key} aria-current={page === key ? 'page' : undefined} onClick={() => go(key)}>
                <Icon size={18} aria-hidden="true" />
                {label}
              </button>
            ))
          ) : role === 'agent' ? (
            <>
              <button aria-current={agentPage === 'book' ? 'page' : undefined} onClick={() => setAgentPage('book')}><Ticket size={18} aria-hidden="true" /> Book seats</button>
              <button aria-current={agentPage === 'account' ? 'page' : undefined} onClick={() => setAgentPage('account')}><ListChecks size={18} aria-hidden="true" /> My bookings</button>
            </>
          ) : (
            <button aria-current="page"><Building2 size={18} aria-hidden="true" /> Operators</button>
          )}
        </nav>
        <button className="rail-signout" onClick={signOut}>
          <LogOut size={18} aria-hidden="true" />
          Sign out
        </button>
      </aside>
      <div className="app-main">
        {opened && (
          <p className="team-banner" role="status">
            <Eye size={16} aria-hidden="true" />
            <span>You are working in <b>{opened.name}</b>'s account.</span>
            <button className="link" onClick={backToConsole}><ArrowLeft size={14} aria-hidden="true" /> Back to operators</button>
          </p>
        )}
        {role === 'platform' ? <Console /> : role === 'agent' ? <AgentPortal page={agentPage} /> : page === 'setup' && canSetup ? <Setup onChange={status.reload} /> : page === 'dashboard' ? <Dashboard onSetup={() => go('setup')} /> : <Counter />}
      </div>
    </div>
  );
}

const booking = location.pathname.match(/^\/book\/([^/]+)/);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <TooltipProvider>{booking ? <Passenger code={decodeURIComponent(booking[1])} /> : <App />}</TooltipProvider>
    <Toaster position="top-right" richColors closeButton />
  </StrictMode>,
);
