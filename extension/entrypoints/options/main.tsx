import { useEffect, useState, type FormEvent } from 'react';
import { createRoot } from 'react-dom/client';
import { browser } from 'wxt/browser';
import { credential, errorText, frame, invitation, mediaUrl, normalizeBackend, openSocket, serverEvent, VERSION } from '../../network';
import {
  hostedBackend, preferences, privacyAccepted, privacyPolicyUrl, savePreferences, saveSession, setPrivacyConsent,
} from '../../storage';
import { LanguagePicker, usePageLanguage } from '../../components/language';
import { translate as t } from '../../i18n';
import './options.css';

type Invitation = ReturnType<typeof invitation>;

class RoomPasswordError extends Error {
  constructor(incorrect: boolean) {
    super(t(incorrect ? 'roomPasswordIncorrect' : 'roomPasswordRequired'));
  }
}

function inviteFromHash() {
  try { return decodeURIComponent(location.hash.slice(1)); } catch { return ''; }
}

function Options() {
  usePageLanguage();
  const [initialInvite] = useState(inviteFromHash);
  const [backend, setBackend] = useState('');
  const [name, setName] = useState('Guest');
  const [diagnostics, setDiagnostics] = useState(false);
  const [link, setLink] = useState(initialInvite);
  const [initializing, setInitializing] = useState(true);
  const [consented, setConsented] = useState(false);
  const [setupInvite, setSetupInvite] = useState<Invitation>();
  const [protectedInvite, setProtectedInvite] = useState<Invitation>();
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');

  useEffect(() => {
    if (location.hash) history.replaceState(null, '', location.pathname);
    void privacyAccepted().then(accepted => {
      setConsented(accepted);
      if (accepted) begin();
      else setInitializing(false);
    });
  }, [initialInvite]);

  // Loads the settings and follows an invitation the page was opened with. Runs only after consent.
  function begin() {
    void preferences().then(async value => {
      setBackend(value.backend);
      setName(value.name);
      setDiagnostics(value.diagnostics);
      if (!initialInvite) {
        setInitializing(false);
        return;
      }

      const invite = invitation(initialInvite);
      const allowed = await browser.permissions.contains({ origins: [`${invite.backend}/*`] });
      if (allowed && value.savedBackend === invite.backend) {
        await verifyServer(invite.backend);
        try {
          await enterRoom(invite, value.name.trim() || 'Guest');
        } catch (error) {
          if (error instanceof RoomPasswordError) setProtectedInvite(invite);
          setStatus(error instanceof Error ? error.message : t('joinFailed'));
          setInitializing(false);
        }
      } else {
        setBackend(invite.backend);
        setSetupInvite(invite);
        setInitializing(false);
      }
    }).catch(error => {
      setStatus(error instanceof Error ? error.message : t('joinFailed'));
      setInitializing(false);
    });
  }

  async function agree() {
    setBusy(true);
    await setPrivacyConsent(true);
    setBusy(false);
    setStatus('');
    setConsented(true);
    setInitializing(true);
    begin();
  }

  async function withdraw() {
    await setPrivacyConsent(false);
    setConsented(false);
    setStatus(t('privacyWithdrawn'));
  }

  function showJoinError(error: unknown, invite?: Invitation) {
    if (error instanceof RoomPasswordError) setProtectedInvite(invite);
    setStatus(error instanceof Error ? error.message : t('joinFailed'));
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    try {
      const origin = normalizeBackend(backend);
      await requestAccess(origin);
      await verifyServer(origin);
      await savePreferences({ backend: origin, name: name.trim(), diagnostics });
      if (setupInvite) {
        setStatus(t('joiningRoom'));
        try { await enterRoom(setupInvite, name.trim()); }
        catch (error) { showJoinError(error, setupInvite); }
      } else {
        setStatus(t('serverSaved'));
      }
    } catch (error) { setStatus(error instanceof Error ? error.message : t('serverUnreachable')); }
    finally { setBusy(false); }
  }

  async function join(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    let invite = protectedInvite;
    try {
      if (!invite) {
        invite = invitation(link);
        await requestAccess(invite.backend);
        await verifyServer(invite.backend);
      }
      setStatus(t('joiningRoom'));
      await enterRoom(invite, name.trim(), protectedInvite ? password : undefined);
    } catch (error) {
      showJoinError(error, invite);
    } finally {
      setBusy(false);
      setPassword('');
    }
  }

  if (initializing) return <main>
    <h1 className="wordmark"><img src="/logo.svg" alt="" width="44" height="44" />{t('watchTogether')}</h1>
    <p role="status">{t(initialInvite ? 'joiningRoom' : 'loadingSettings')}</p>
  </main>;

  if (!consented) return <main>
    <header>
      <h1 className="wordmark"><img src="/logo.svg" alt="" width="44" height="44" />{t('watchTogether')}</h1>
    </header>
    <LanguagePicker />
    <PrivacyNotice busy={busy} onAgree={() => void agree()} />
    <p role="status" className="status">{status}</p>
    <footer>{t('independentNotice')}</footer>
  </main>;

  return <main>
    <header>
      <h1 className="wordmark"><img src="/logo.svg" alt="" width="44" height="44" />{t('watchTogether')}</h1>
      {!protectedInvite && <p>{setupInvite ? t('invitationSetup') : t('optionsTagline')}</p>}
    </header>
    <LanguagePicker />
    <label>{t('displayName')}<input required maxLength={32} value={name} onChange={event => setName(event.target.value)} /></label>
    {protectedInvite && <form onSubmit={join}>
      <h2>{t('joinHeading')}</h2>
      <label>{t('roomPassword')}<input type="password" required autoFocus autoComplete="off" maxLength={72}
        value={password} onChange={event => setPassword(event.target.value)} /></label>
      <button disabled={busy || !name.trim() || !password}>{t('joinRoom')}</button>
    </form>}
    {!protectedInvite && !setupInvite && <form onSubmit={join}>
      <h2>{t('joinHeading')}</h2>
      <label>{t('invitationLink')}<input type="url" required value={link} onChange={event => setLink(event.target.value)} /></label>
      <button disabled={busy || !name.trim()}>{t('joinRoom')}</button>
    </form>}
    {!protectedInvite && <form onSubmit={save}>
      <h2>{t('roomServer')}</h2>
      <label>{t('serverAddress')}<input type="url" required readOnly={!!setupInvite} placeholder="https://watch.example.com"
        value={backend} onChange={event => setBackend(event.target.value)} /></label>
      {!setupInvite && hostedBackend && <button type="button" className="secondary" onClick={() => setBackend(hostedBackend)}>{t('useHostedServer')}</button>}
      <label className="check"><input type="checkbox" checked={diagnostics} onChange={event => setDiagnostics(event.target.checked)} /> {t('showDiagnostics')}</label>
      <button disabled={busy || !name.trim()}>{t('verifyAndSave')}</button>
    </form>}
    {!protectedInvite && !setupInvite && <section className="panel" aria-labelledby="privacy-heading">
      <h2 id="privacy-heading">{t('privacyHeading')}</h2>
      <p>{t('privacySummary')} {t('privacyRequest')}</p>
      <a href={privacyPolicyUrl} target="_blank" rel="noopener">{t('privacyPolicy')}</a>
      <button type="button" className="secondary" onClick={() => void withdraw()}>{t('privacyWithdraw')}</button>
    </section>}
    <p role="status" className="status">{status}</p>
    <footer>{t('independentNotice')}</footer>
  </main>;
}

function PrivacyNotice({ busy, onAgree }: { busy: boolean; onAgree: () => void }) {
  const items = ['privacyNoticeName', 'privacyNoticeVideo', 'privacyNoticeMessages', 'privacyNoticeIp', 'privacyNoticeCalls'] as const;
  return <section className="panel" aria-labelledby="privacy-notice-title">
    <h2 id="privacy-notice-title">{t('privacyNoticeTitle')}</h2>
    <p>{t('privacyNoticeIntro')}</p>
    <ul>{items.map(item => <li key={item}>{t(item)}</li>)}</ul>
    <p>{t('privacyNoticeRetention')}</p>
    <p>{t('privacyNoticeConsent')}</p>
    <a href={privacyPolicyUrl} target="_blank" rel="noopener">{t('privacyPolicy')}</a>
    <button type="button" disabled={busy} onClick={onAgree}>{t('privacyAgree')}</button>
  </section>;
}

async function requestAccess(origin: string) {
  const allowed = await browser.permissions.request({ origins: [`${origin}/*`] });
  if (!allowed) throw new Error(t('permissionDeclined'));
}

async function verifyServer(origin: string) {
  const response = await fetch(`${origin}/api/watch`, {
    credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(6000),
  });
  const service = await response.json();
  if (!response.ok || !['wogether', 'watch-together'].includes(service?.service) || service.version !== VERSION
      || service.websocket_path !== '/api/watch/socket') throw new Error(t('unsupportedServer'));
}

async function enterRoom({ backend, token }: Invitation, name: string, password?: string) {
  const tab = await browser.tabs.getCurrent();
  if (tab?.id === undefined) throw new Error(t('openFromToolbar'));
  const guest = credential();
  const state = await exchange(backend, token, guest, name, password);
  await saveSession(tab.id, { backend, credential: guest, roomId: state.id });
  location.replace(mediaUrl(state.media));
}

function exchange(backend: string, invite: string, guest: string, name: string, password?: string) {
  const command = frame({ type: 'join', credential: guest, invite, name, password });
  return new Promise<Extract<NonNullable<ReturnType<typeof serverEvent>>, { type: 'welcome' }>['state']>((resolve, reject) => {
    const socket = openSocket(backend);
    const timeout = setTimeout(() => { socket.close(); reject(new Error(t('roomNoAnswer'))); }, 8000);
    socket.onopen = () => socket.send(JSON.stringify(command));
    socket.onmessage = ({ data }) => {
      const event = serverEvent(data);
      if (event?.type === 'welcome') {
        resolve(event.state);
        clearTimeout(timeout);
        socket.close();
      } else if (event?.type === 'error' && event.id === command.id) {
        const code = event.code;
        reject(code === 'password_required' || code === 'incorrect_password'
          ? new RoomPasswordError(code === 'incorrect_password')
          : new Error(t(errorText[code])));
        clearTimeout(timeout);
        socket.close();
      }
    };
    socket.onclose = () => { clearTimeout(timeout); reject(new Error(t('roomConnectionClosed'))); };
  });
}

createRoot(document.getElementById('root')!).render(<Options />);
