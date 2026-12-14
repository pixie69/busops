import { Choice } from '@/components/Choice';
import { Plug } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { api } from '../api';
import { useResource, type Notify } from './Setup';

type Channels = { providers: string[]; channels: { id: number; provider: string; active: boolean }[] };

export function Otas({ notify }: { notify: Notify }) {
  const list = useResource<Channels>('/api/ota-channels');
  const [provider, setProvider] = useState('webhook');
  const [url, setUrl] = useState('');
  const [secret, setSecret] = useState('');
  const [apiKey, setApiKey] = useState('');

  const add = async (e: FormEvent) => {
    e.preventDefault();
    try {
      const config = provider === 'webhook' ? { url, secret } : {};
      const res = await api<{ apiKey: string }>('/api/ota-channels', { method: 'POST', body: { provider, config } });
      setApiKey(res.apiKey);
      setUrl('');
      setSecret('');
      notify(`Connected ${provider}. Copy the API key below; it is shown only once.`);
      list.reload();
    } catch (err) {
      notify((err as Error).message, 'error');
    }
  };

  return (
    <>
      <h2>OTA connections</h2>
      <p className="muted">Each connection gets its own API key. The OTA uses it to search trips and book seats, and we send it seat changes as they happen.</p>
      <div className="scroll">
        <table>
          <thead><tr><th>Connection</th><th>Status</th></tr></thead>
          <tbody>
            {list.data?.channels.map(c => <tr key={c.id}><td>{c.provider}</td><td>{c.active ? 'Active' : 'Off'}</td></tr>)}
            {list.data?.channels.length === 0 && <tr><td colSpan={2} className="muted">No OTAs connected yet.</td></tr>}
          </tbody>
        </table>
      </div>

      {apiKey && (
        <p className="notice ok">API key: <code>{apiKey}</code></p>
      )}

      <form className="card inline-form" onSubmit={add}>
        <h3 className="wide">Connect an OTA</h3>
        <label>Connection type
          <Choice value={provider} onChange={setProvider} options={list.data?.providers.map(p => ({ value: p, label: p })) ?? []} />
        </label>
        {provider === 'webhook' && (
          <>
            <label>OTA's update URL<input type="url" value={url} onChange={e => setUrl(e.target.value)} required /></label>
            <label>Signing secret<input value={secret} onChange={e => setSecret(e.target.value)} required minLength={16} /></label>
          </>
        )}
        <button className="primary narrow"><Plug size={16} aria-hidden="true" /> Connect</button>
      </form>
    </>
  );
}
