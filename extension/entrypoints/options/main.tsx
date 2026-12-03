import { useEffect, useState, type FormEvent } from 'react';
import { createRoot } from 'react-dom/client';
import { browser } from 'wxt/browser';
import { credential, errorText, frame, invitation, mediaUrl, normalizeBackend, openSocket, serverEvent, VERSION } from '../../network';
import { hostedBackend, preferences, savePreferences, saveSession } from '../../storage';
import './options.css';
import { translate as t } from '../../i18n';

function inviteFromHash() {
  try { return decodeURIComponent(location.hash.slice(1)); } catch { return ''; }
}

function Options() {
  const [backend, setBackend] = useState('');
  const [name, setName] = useState('Guest');
  const [diagnostics, setDiagnostics] = useState(false);
  const [link, setLink] = useState(inviteFromHash);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');

  useEffect(() => {
    if (location.hash) history.replaceState(null, '', location.pathname);
    void preferences().then(value => {
      setBackend(value.backend);
      setName(value.name);
      setDiagnostics(value.diagnostics);
    });
  }, []);

  async function authorize(origin: string) {
    const allowed = await browser.permissions.request({ origins: [`${origin}/*`] });
    if (!allowed) throw new Error('Permission to connect to this server was declined.');
    const response = await fetch(`${origin}/api/watch`, {
      credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(6000),
    });
    const service = await response.json();
    if (!response.ok || service?.service !== 'watch-together' || service.version !== VERSION
        || service.websocket_path !== '/api/watch/socket') throw new Error('This server does not support the required protocol.');
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    try {
      const origin = normalizeBackend(backend);
      await authorize(origin);
      await savePreferences({ backend: origin, name: name.trim(), diagnostics });
      setStatus('Server verified. Settings saved.');
    } catch (error) { setStatus(error instanceof Error ? error.message : 'Could not reach the server.'); }
    finally { setBusy(false); }
  }

  async function join(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    try {
      const { backend, token } = invitation(link);
      await authorize(backend);
      const tab = await browser.tabs.getCurrent();
      if (tab?.id === undefined) throw new Error('Open the invitation from the extension toolbar.');
      const guest = credential();
      const state = await exchange(backend, token, guest, name.trim());
      await saveSession(tab.id, { backend, credential: guest, roomId: state.id });
      await browser.tabs.update(tab.id, { url: mediaUrl(state.media) });
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'The room could not be joined.');
    } finally { setBusy(false); }
  }

  return <main>
    <header><h1>{t('watchTogether')}</h1><p>Private watch rooms in Netflix and YouTube.</p></header>
    <label>{t('displayName')}<input required maxLength={32} value={name} onChange={event => setName(event.target.value)} /></label>
    <form onSubmit={join}>
      <h2>{t('joinHeading')}</h2>
      <label>{t('invitationLink')}<input type="url" required value={link} onChange={event => setLink(event.target.value)} /></label>
      <button disabled={busy || !name.trim()}>{t('joinRoom')}</button>
    </form>
    <form onSubmit={save}>
      <h2>{t('roomServer')}</h2>
      <label>{t('serverAddress')}<input type="url" required placeholder="https://watch.example.com" value={backend} onChange={event => setBackend(event.target.value)} /></label>
      {hostedBackend && <button type="button" className="secondary" onClick={() => setBackend(hostedBackend)}>Use hosted server</button>}
      <label className="check"><input type="checkbox" checked={diagnostics} onChange={event => setDiagnostics(event.target.checked)} /> Show connection diagnostics inside rooms</label>
      <button disabled={busy || !name.trim()}>{t('verifyAndSave')}</button>
    </form>
    <p role="status" className="status">{status}</p>
    <footer>Independent extension. No affiliation with Netflix or YouTube.</footer>
  </main>;
}

function exchange(backend: string, invite: string, guest: string, name: string) {
  const command = frame({ type: 'join', credential: guest, invite, name });
  return new Promise<Extract<NonNullable<ReturnType<typeof serverEvent>>, { type: 'welcome' }>['state']>((resolve, reject) => {
    const socket = openSocket(backend);
    const timeout = setTimeout(() => { socket.close(); reject(new Error('The room did not answer.')); }, 8000);
    socket.onopen = () => socket.send(JSON.stringify(command));
    socket.onmessage = ({ data }) => {
      const event = serverEvent(data);
      if (event?.type === 'welcome') {
        resolve(event.state);
        clearTimeout(timeout);
        socket.close();
      } else if (event?.type === 'error' && event.id === command.id) {
        reject(new Error(errorText[event.code]));
        clearTimeout(timeout);
        socket.close();
      }
    };
    socket.onclose = () => { clearTimeout(timeout); reject(new Error('The room connection closed.')); };
  });
}

createRoot(document.getElementById('root')!).render(<Options />);
