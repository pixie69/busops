import { useEffect, useState, type FormEvent } from 'react';
import { api } from './api';
import { Logo } from './Logo';
import { CAPTCHA_ID, loadMsg91, msg91, type Msg91Widget } from './msg91';

export function Login({ onSignedIn }: { onSignedIn: (token: string) => void }) {
  const [operatorCode, setOperatorCode] = useState('');
  const [phone, setPhone] = useState('');
  const [code, setCode] = useState('');
  const [sent, setSent] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [widget, setWidget] = useState<Msg91Widget | null>(null);

  useEffect(() => {
    api<Partial<Msg91Widget>>('/api/auth/widget')
      .then(w => w.widgetId && w.tokenAuth && setWidget({ widgetId: w.widgetId, tokenAuth: w.tokenAuth }))
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (widget) loadMsg91(widget).then(ok => ok || setError('SMS login could not load. Check your connection and reload.'));
  }, [widget]);

  async function sendCode(again: boolean) {
    await api('/api/auth/otp', { method: 'POST', body: { operatorCode, phone } });
    if (widget) await msg91(again ? 'retryOtp' : 'sendOtp', again ? null : `91${phone}`);
  }

  async function signIn() {
    if (widget) {
      const verified = await msg91('verifyOtp', code).catch(() => null);
      if (verified?.message) return api<{ token: string }>('/api/auth/msg91', { method: 'POST', body: { operatorCode, phone, accessToken: verified.message } });
    }
    return api<{ token: string }>('/api/auth/verify', { method: 'POST', body: { operatorCode, phone, code } });
  }

  async function run(task: () => Promise<void>) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await task();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    run(async () => {
      if (!sent) {
        await sendCode(false);
        setSent(true);
      } else {
        onSignedIn((await signIn()).token);
      }
    });
  }

  const resend = () => run(async () => {
    await sendCode(true);
    setCode('');
    setNotice('A new code is on its way.');
  });

  return (
    <main className="login">
      <form className="panel" onSubmit={submit}>
        <Logo size={44} />
        <h1>{sent ? 'Enter your code' : 'Sign in to BusOps'}</h1>
        <p className="muted">{sent ? `We sent a 6-digit code to ${phone}.` : 'Use the mobile number your operator registered.'}</p>
        <label htmlFor="op">Operator code</label>
        <input id="op" value={operatorCode} onChange={e => setOperatorCode(e.target.value.trim())} disabled={sent} required />
        <label htmlFor="phone">Mobile number</label>
        <input id="phone" inputMode="numeric" maxLength={10} value={phone} onChange={e => setPhone(e.target.value.replace(/\D/g, ''))} disabled={sent} required />
        {sent && (
          <>
            <label htmlFor="code">6-digit code</label>
            <input id="code" inputMode="numeric" maxLength={6} autoFocus value={code} onChange={e => setCode(e.target.value.replace(/\D/g, ''))} required />
          </>
        )}
        {widget && <div id={CAPTCHA_ID} hidden={sent} />}
        {error && <p className="error" role="alert">{error}</p>}
        {notice && <p className="muted" role="status">{notice}</p>}
        <button className="primary" disabled={busy}>{busy ? (sent ? 'Checking…' : 'Sending…') : sent ? 'Sign in' : 'Send code'}</button>
        {sent && (
          <>
            <button type="button" className="link" onClick={resend} disabled={busy}>Resend code</button>
            <button type="button" className="link" onClick={() => (setSent(false), setCode(''), setError(''), setNotice(''))}>Use a different number</button>
          </>
        )}
      </form>
    </main>
  );
}
