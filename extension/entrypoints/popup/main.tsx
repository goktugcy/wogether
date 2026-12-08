import { useEffect, useState, type FormEvent } from 'react';
import { createRoot } from 'react-dom/client';
import { browser, type Browser } from 'wxt/browser';
import { invitation, normalizeBackend, requestAccess, verifyServer } from '../../network';
import { preferences, privacyAccepted, savePreferences, tabSession } from '../../storage';
import { usePageLanguage } from '../../components/language';
import { translate as t, type MessageKey } from '../../i18n';
import './popup.css';

const optionsUrl = browser.runtime.getURL('/options.html');
const coffeeUrl = 'https://buymeacoffee.com/goktugcy';

function invitationIn(url?: string) {
  if (!url) return '';
  try {
    invitation(url);
    return url;
  } catch { return ''; }
}

function errorMessage(error: unknown, fallback: MessageKey) {
  return error instanceof Error ? error.message : t(fallback);
}

function Popup() {
  usePageLanguage();
  const [ready, setReady] = useState(false);
  const [consented, setConsented] = useState(false);
  const [tab, setTab] = useState<Browser.tabs.Tab>();
  const [inRoom, setInRoom] = useState(false);
  const [backend, setBackend] = useState('');
  const [hasServer, setHasServer] = useState(false);
  const [link, setLink] = useState('');
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');

  useEffect(() => {
    void Promise.all([browser.tabs.query({ active: true, currentWindow: true }), privacyAccepted(), preferences()])
      .then(async ([[active], accepted, value]) => {
        setTab(active);
        setConsented(accepted);
        setBackend(value.backend);
        setHasServer(!!value.savedBackend);
        // An invitation open in this tab is the one the participant most likely wants to join.
        setLink(invitationIn(active?.url));
        setInRoom(active?.id !== undefined && !!await tabSession(active.id));
        setReady(true);
      });
  }, []);

  async function openSettings() {
    await browser.tabs.create({ url: optionsUrl });
    window.close();
  }

  async function togglePanel() {
    try {
      if (tab?.id !== undefined && await browser.tabs.sendMessage(tab.id, 'toggle-room-panel') === true) window.close();
    } catch { /* The video page may still be loading. */ }
  }

  // The settings page checks the server and its permission, asks for a room password, and opens the video.
  async function join(event: FormEvent) {
    event.preventDefault();
    const invite = link.trim();
    try { invitation(invite); } catch (error) {
      setStatus(errorMessage(error, 'invalidInvitation'));
      return;
    }
    const url = `${optionsUrl}#${encodeURIComponent(invite)}`;
    if (tab?.id !== undefined && invitationIn(tab.url) === invite) await browser.tabs.update(tab.id, { url });
    else await browser.tabs.create({ url });
    window.close();
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    try {
      const origin = normalizeBackend(backend);
      await requestAccess(origin);
      await verifyServer(origin);
      const value = await preferences();
      await savePreferences({ backend: origin, name: value.name, diagnostics: value.diagnostics });
      setBackend(origin);
      setHasServer(true);
      setStatus(t('serverSaved'));
    } catch (error) { setStatus(errorMessage(error, 'serverUnreachable')); }
    finally { setBusy(false); }
  }

  return <main>
    <header>
      <img src="/logo.svg" alt="" width="28" height="28" />
      <h1>{t('watchTogether')}</h1>
    </header>
    {!ready ? <p role="status">{t('loadingSettings')}</p> : !consented ? <section className="panel">
      <p>{t('acceptPrivacyFirst')}</p>
      <button type="button" onClick={() => void openSettings()}>{t('openSettings')}</button>
    </section> : <>
      {inRoom && <button type="button" className="secondary" onClick={() => void togglePanel()}>{t('toggleRoomPanel')}</button>}
      <form onSubmit={event => void join(event)}>
        <label htmlFor="invitation">{t('invitationLink')}</label>
        <div className="row">
          <input id="invitation" type="url" required value={link} onChange={event => setLink(event.target.value)} />
          <button disabled={busy}>{t('joinRoom')}</button>
        </div>
      </form>
      <form onSubmit={event => void save(event)}>
        <label htmlFor="server">{t('serverAddress')}</label>
        <div className="row">
          <input id="server" type="url" required placeholder="https://watch.example.com" value={backend}
            onChange={event => setBackend(event.target.value)} />
          <button disabled={busy}>{t('verifyAndSave')}</button>
        </div>
        {!hasServer && <p className="hint">{t('serverHint')}</p>}
      </form>
      <p role="status" className="status">{status}</p>
    </>}
    <footer>
      {ready && consented && <button type="button" className="link" onClick={() => void openSettings()}>{t('openSettings')}</button>}
      <a className="coffee" href={coffeeUrl} target="_blank" rel="noopener noreferrer">
        <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2"
          strokeLinecap="round" strokeLinejoin="round">
          <path d="M17 8h1a4 4 0 0 1 0 8h-1" /><path d="M3 8h14v9a4 4 0 0 1-4 4H7a4 4 0 0 1-4-4Z" /><path d="M6 2v2M10 2v2M14 2v2" />
        </svg>
        {t('supportCoffee')}
      </a>
    </footer>
  </main>;
}

document.title = t('extensionName');
createRoot(document.getElementById('root')!).render(<Popup />);
