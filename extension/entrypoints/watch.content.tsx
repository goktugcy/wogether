import { createRoot } from 'react-dom/client';
import { browser } from 'wxt/browser';
import type { ChatMessage, Media } from '../protocol/generated';
import { NetflixAdapter, netflixControls, netflixMedia } from '../adapters/netflix';
import { YoutubeAdapter, youtubeControls } from '../adapters/youtube';
import { Panel, type PanelState } from '../components/panel';
import panelCss from '../components/panel.css?inline';
import { translate } from '../i18n';
import { errorText, mediaFromUrl, sameMedia } from '../network';
import type { ConnectionUpdate } from '../room-connection';
import { preferences } from '../storage';
import { Synchronizer } from '../synchronizer';
import type { Control, TabRequest } from './background';

export default defineContentScript({
  matches: ['https://www.netflix.com/*', 'https://www.youtube.com/*'],
  runAt: 'document_idle',
  main(ctx) {
    const netflix = location.hostname === 'www.netflix.com';
    const Adapter = netflix ? NetflixAdapter : YoutubeAdapter;
    const shell = document.createElement('div');
    const shadow = shell.attachShadow({ mode: 'closed' });
    const style = document.createElement('style');
    style.textContent = panelCss;
    const mount = document.createElement('div');
    shadow.append(style, mount);
    for (const type of ['keydown', 'keyup', 'keypress', 'click', 'dblclick', 'pointerdown', 'pointerup']) {
      shadow.addEventListener(type, event => event.stopPropagation());
    }
    document.body.append(shell);
    const root = createRoot(mount);
    const controls = new Map<HTMLElement, HTMLElement>();
    let state: PanelState = { status: 'idle', chat: [], diagnostics: false, pending: false };
    let pendingChat: string | undefined;
    let port: ReturnType<typeof browser.runtime.connect> | undefined;
    let reconnect: ReturnType<typeof setTimeout> | undefined;
    let refresh: ReturnType<typeof setTimeout> | undefined;
    let lastTalk = 0;
    let requestBase: { token: string; resolve: (value?: string) => void } | undefined;

    const update = (next: Partial<PanelState>) => {
      state = { ...state, ...next };
      render();
    };

    const inviteLink = (token: string) => new Promise<string | undefined>(resolve => {
      requestBase?.resolve();
      requestBase = { token, resolve };
      post({ kind: 'invitation_url', token });
    });

    const post = (request: TabRequest) => {
      try { port?.postMessage(request); } catch { /* The runtime disconnect handler restores the room. */ }
    };

    const send = (command: Control, id: string = crypto.randomUUID()) => {
      if (command.type === 'typing') {
        if (Date.now() - lastTalk < 1500) return;
        lastTalk = Date.now();
      }
      if (command.type === 'revoke') update({ invite: undefined });
      if (command.type === 'chat') {
        pendingChat = id;
        update({ pending: true });
      }
      post({ kind: 'command', command, id });
    };
    const options = () => post({ kind: 'options' });
    const adapter = new Adapter(event => sync.local(event));
    const sync = new Synchronizer(adapter, send, message => update({ message }));
    const retry = () => { update({ message: undefined }); sync.retry(); };
    const render = () => root.render(<Panel value={state} send={send} retry={retry} options={options} inviteLink={inviteLink} />);

    function recordChat(message: ChatMessage) {
      if (!state.chat.some(item => item.id === message.id)) update({ chat: [...state.chat.slice(-39), message] });
    }

    type RuntimeUpdate = ConnectionUpdate | { kind: 'invitation_url'; token: string; url?: string };
    function consume(updateMessage: RuntimeUpdate) {
      if (updateMessage.kind === 'invitation_url') {
        if (requestBase?.token === updateMessage.token) { requestBase.resolve(updateMessage.url); requestBase = undefined; }
        return;
      }
      if (updateMessage.kind === 'clock') {
        sync.clock(updateMessage.offset);
        if (state.diagnostics) update({ latency: updateMessage.latency });
        return;
      }
      if (updateMessage.kind === 'connection') {
        sync.connection(updateMessage.status === 'connected');
        if (updateMessage.status === 'idle') {
          sync.clear();
          update({ status: 'idle', room: undefined, invite: undefined, chat: [], pending: false, message: updateMessage.message });
        } else {
          update({ status: updateMessage.status, message: updateMessage.message });

        }
        return;
      }
      const { event } = updateMessage;
      switch (event.type) {
        case 'welcome':
          update({ room: event.state, participant: event.participant_id, chat: event.history, pending: !!pendingChat, invite: undefined });
          sync.welcome(event.state, event.participant_id, updateMessage.resumed);
          break;
        case 'state':
          if (state.room && state.room.id === event.state.id && event.state.serial >= state.room.serial) {
            update({ room: event.state });
            sync.state(event.state);
          }
          break;
        case 'chat': recordChat(event.message); break;
        case 'invite': update({ invite: { token: event.token, expires: event.expires_at_ms } }); break;
        case 'error':
          if (event.id === pendingChat) { pendingChat = undefined; update({ pending: false }); }
          update({ message: errorText[event.code] });
          if (event.code === 'stale') { sync.rejectedTransition(); send({ type: 'sync' }); }
          break;
        case 'ack':
          if (event.id === pendingChat) { pendingChat = undefined; update({ pending: false }); }
          break;
      }
    }

    function connect() {
      if (ctx.isInvalid) return;
      const connection = browser.runtime.connect({ name: 'watch-together' });
      port = connection;
      connection.onMessage.addListener(consume);
      connection.onDisconnect.addListener(() => {
        if (port !== connection || ctx.isInvalid) return;
        port = undefined;
        pendingChat = undefined;
        sync.connection(false);
        if (state.room || state.status !== 'idle') update({ status: 'reconnecting', pending: false });
        reconnect = setTimeout(connect, 900);
      });
    }

    function create(media?: Media) {
      if (state.room) return;
      if (!media) {
        update({ message: 'Open a supported video to create a room.' });
        return;
      }
      const local = adapter.sample();
      const current = sameMedia(local.media, media) && local.readiness === 'ready';
      if (current) adapter.pause();
      post({ kind: 'create', media, position: current ? local.position : 0 });
    }

    function refreshPage() {
      refresh = undefined;
      sync.reconcile();
      for (const [target, control] of controls) {
        if (!target.isConnected || !control.isConnected) { control.remove(); controls.delete(target); }
      }
      const anchors = netflix ? netflixControls() : youtubeControls();
      for (const target of anchors) {
        if (controls.has(target) || target.closest('a, button')) continue;
        const control = document.createElement('span');
        const isolated = control.attachShadow({ mode: 'closed' });
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = translate('watchTogether');
        const css = document.createElement('style');
        css.textContent = `:host{display:inline-flex;vertical-align:middle;margin:4px}button{white-space:nowrap;border:1px solid #625a74;border-radius:18px;color:#faf5ff;background:#282431;padding:7px 12px;min-height:32px;font:600 13px system-ui;cursor:pointer}button:hover{background:#3c334a}button:focus-visible{outline:2px solid #dec9ff;outline-offset:2px}`;
        button.addEventListener('click', event => {
          event.preventDefault();
          event.stopPropagation();
          create(netflix ? netflixMedia(target) ?? mediaFromUrl(location.href, true) : mediaFromUrl(location.href));
        });
        isolated.append(css, button);
        controls.set(target, control);
        target.append(control);
      }
      for (const [target, control] of controls) {
        if (!anchors.includes(target)) { control.remove(); controls.delete(target); }
      }
    }

    function markDirty() { refresh ??= setTimeout(refreshPage, 220); }
    const observer = new MutationObserver(markDirty);
    observer.observe(document.body, { subtree: true, childList: true });
    ctx.addEventListener(window, 'popstate', markDirty);
    ctx.addEventListener(document, 'yt-navigate-finish', markDirty);
    ctx.addEventListener(document, 'fullscreenchange', () => {
      const element = document.fullscreenElement;
      (element && !(element instanceof HTMLVideoElement) ? element : document.body).append(shell);
      shell.hidden = element instanceof HTMLVideoElement;
    });
    ctx.addEventListener(window, 'pageshow', () => { if (!port) connect(); markDirty(); });
    ctx.onInvalidated(() => {
      clearTimeout(reconnect);
      clearTimeout(refresh);
      observer.disconnect();
      port?.disconnect();
      sync.clear();
      adapter.destroy();
      root.unmount();
      shell.remove();
      for (const control of controls.values()) control.remove();
    });
    void preferences().then(value => update({ diagnostics: value.diagnostics }));
    connect();
    refreshPage();
  },
});
