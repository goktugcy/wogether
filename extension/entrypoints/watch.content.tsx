import { createRoot } from 'react-dom/client';
import { browser, type Browser } from 'wxt/browser';
import type { ChatMessage, Media } from '../protocol/generated';
import type { WatchControl } from '../adapters/media';
import { DisneyAdapter, disneyControls } from '../adapters/disney';
import { followNetflixControl, NetflixAdapter, netflixControls } from '../adapters/netflix';
import { YoutubeAdapter, youtubeControls } from '../adapters/youtube';
import { Panel, type PanelState } from '../components/panel';
import { emojiLifetime, floatingEmoji, RoomEffects, type BreakNotice, type FloatingEmoji } from '../components/room-effects';
import effectsCss from '../components/room-effects.css?inline';
import panelCss from '../components/panel.css?inline';
import '../components/room-layout.css';
import watchButtonCss from '../components/watch-button.css?inline';
import { loadLanguage, subscribeLanguage, translate } from '../i18n';
import { errorText, mediaFromUrl, reconnectDelay, sameMedia } from '../network';
import type { ConnectionUpdate } from '../room-connection';
import { preferences } from '../storage';
import { Synchronizer } from '../synchronizer';
import { monotonicTime } from '../sync-engine';
import type { Control, TabRequest } from './background';

function matchControlSize(host: HTMLElement, native: HTMLElement, text?: { label: string; metrics: CanvasRenderingContext2D }) {
  const style = getComputedStyle(native);
  let fontSize = style.fontSize;
  if (text) {
    text.metrics.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    const labelWidth = text.metrics.measureText(text.label).width;
    const available = native.offsetWidth - 12;
    if (labelWidth > available) fontSize = `${Math.max(10, Math.floor(parseFloat(fontSize) * available / labelWidth))}px`;
  }
  const dimensions = {
    width: `${native.offsetWidth}px`,
    height: `${native.offsetHeight}px`,
    margin: style.margin,
    'align-self': style.alignSelf,
    'border-radius': style.borderRadius,
    'font-family': style.fontFamily,
    'font-size': fontSize,
    'font-weight': style.fontWeight,
  };
  for (const [property, value] of Object.entries(dimensions)) {
    const name = `--watch-control-${property}`;
    if (host.style.getPropertyValue(name) !== value) host.style.setProperty(name, value);
  }
}

export default defineContentScript({
  matches: ['https://www.netflix.com/*', 'https://www.youtube.com/*', 'https://www.disneyplus.com/*'],
  runAt: 'document_start',
  async main(ctx) {
    const netflix = location.hostname === 'www.netflix.com';
    const shell = document.createElement('div');
    shell.dataset.watchRoomPanel = netflix ? 'netflix' : '';
    shell.hidden = true;
    const shadow = shell.attachShadow({ mode: 'closed' });
    const style = document.createElement('style');
    style.textContent = panelCss;
    const mount = document.createElement('div');
    shadow.append(style, mount);
    for (const type of ['click', 'dblclick', 'pointerdown', 'pointerup']) {
      shadow.addEventListener(type, event => event.stopPropagation());
    }
    // Players can move focus when they replace or hide their controls. A pointer action or Tab ends chat focus.
    let composer: HTMLInputElement | undefined;
    const restoreComposerFocus = () => {
      if (composer?.isConnected && !shell.hidden && !document.fullscreenElement && shadow.activeElement !== composer) {
        composer.focus({ preventScroll: true });
      }
    };
    shadow.addEventListener('focusin', event => {
      const target = event.target;
      composer = target instanceof HTMLInputElement && target.hasAttribute('data-room-composer') ? target : undefined;
    });
    ctx.addEventListener(window, 'focusin', event => {
      if (event.target !== shell) restoreComposerFocus();
    }, { capture: true });
    ctx.addEventListener(window, 'focusout', event => {
      if (composer && event.target === shell && !event.relatedTarget) queueMicrotask(restoreComposerFocus);
    }, { capture: true });
    ctx.addEventListener(window, 'pointerdown', event => {
      if (event.isTrusted && !event.composedPath().includes(shell)) composer = undefined;
    }, { capture: true });
    // Player shortcuts listen in the capture phase and only see the shadow host, so typing in the room reads as
    // hotkeys. This listener is registered before page scripts run; it hides our keys from the page and replays them
    // inside the closed panel, where default actions such as typing and form submission still happen.
    const keyboardHosts = new WeakSet<EventTarget>([shell]);
    const isolateKeys = (event: KeyboardEvent) => {
      if (!event.isTrusted || !event.target) return;
      if (!keyboardHosts.has(event.target)) {
        if (composer?.isConnected && !shell.hidden && !document.fullscreenElement) {
          restoreComposerFocus();
          event.stopImmediatePropagation();
          event.preventDefault();
        }
        return;
      }
      event.stopImmediatePropagation();
      if (event.target !== shell) return;
      if (event.type === 'keydown' && event.key === 'Tab') composer = undefined;
      const { key, code, location: side, repeat, isComposing, ctrlKey, shiftKey, altKey, metaKey, keyCode, charCode } = event;
      const copy = new KeyboardEvent(event.type, {
        key, code, location: side, repeat, isComposing, ctrlKey, shiftKey, altKey, metaKey, keyCode, charCode,
        bubbles: true, cancelable: true,
      });
      (shadow.activeElement ?? mount).dispatchEvent(copy);
      if (copy.defaultPrevented) event.preventDefault();
    };
    for (const type of ['keydown', 'keyup', 'keypress'] as const) {
      ctx.addEventListener(window, type, isolateKeys, { capture: true });
    }
    if (document.readyState === 'loading') {
      await new Promise(resolve => document.addEventListener('DOMContentLoaded', resolve, { once: true }));
    }
    if (ctx.isInvalid) return;
    const disney = location.hostname === 'www.disneyplus.com';
    const Adapter = netflix ? NetflixAdapter : disney ? DisneyAdapter : YoutubeAdapter;
    const label = translate('watchTogether');
    const logo = browser.runtime.getURL('/logo.svg');
    const metrics = netflix || disney ? document.createElement('canvas').getContext('2d') : null;
    document.body.append(shell);
    const root = createRoot(mount);
    const effectsHost = document.createElement('div');
    effectsHost.setAttribute('data-wogether-effects', '');
    const effectsShadow = effectsHost.attachShadow({ mode: 'closed' });
    const effectsStyle = document.createElement('style');
    effectsStyle.textContent = effectsCss;
    const effectsMount = document.createElement('div');
    effectsShadow.append(effectsStyle, effectsMount);
    document.body.append(effectsHost);
    const effectsRoot = createRoot(effectsMount);
    let notice: BreakNotice | undefined;
    let emojis: FloatingEmoji[] = [];
    const renderEffects = () => effectsRoot.render(<RoomEffects notice={notice} emojis={emojis} />);
    const controls = new Map<HTMLElement, { host: HTMLElement; button: HTMLButtonElement; action: WatchControl; stopFollowing?: () => void }>();
    let netflixAnchor: HTMLElement | undefined;
    let netflixPath = '';
    let state: PanelState = { status: 'idle', chat: [], diagnostics: false, pending: false };
    let collapsed = false;
    let waitingForPlayback = 0;
    let pendingChat: string | undefined;
    let port: ReturnType<typeof browser.runtime.connect> | undefined;
    let reconnect: ReturnType<typeof setTimeout> | undefined;
    let portAttempts = 0;
    let lastDiagnostics = -Infinity;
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
    const sync = new Synchronizer(adapter, send, message => update({ message }), undefined, status => {
      const now = performance.now();
      if (status.state === state.sync?.state && status.quality === state.sync.quality
          && (!state.diagnostics || (status.startDelay === state.sync.startDelay && now - lastDiagnostics < 1500))) return;
      lastDiagnostics = now;
      update({ sync: status });
    }, () => post({ kind: 'clock_refresh' }));
    const dismiss = () => update({ message: undefined });
    const retry = () => { dismiss(); sync.retry(); };
    function renderLayout() {
      const active = !!(state.room || state.status !== 'idle' || state.message);
      if (!active) {
        collapsed = false;
        composer = undefined;
      }
      const visible = active && !collapsed && !document.fullscreenElement;
      const reopening = visible && shell.hidden;
      shell.toggleAttribute('hidden', !visible);
      if (reopening) restoreComposerFocus();
      for (const { action, button } of controls.values()) {
        if (action.variant === 'player-watch') labelPlayerControl(button);
      }
    }
    function fullscreenChanged() {
      const fullscreen = document.fullscreenElement;
      const host = fullscreen && !(fullscreen instanceof HTMLVideoElement) ? fullscreen : document.body;
      host.append(effectsHost);
      render();
      markDirty();
    }
    const collapse = (value: boolean) => {
      collapsed = value;
      if (value) composer = undefined;
      render();
    };
    const openCall = () => post({ kind: 'open_call' });
    subscribeLanguage(() => { render(); renderEffects(); });
    void loadLanguage();
    function render() {
      renderLayout();
      root.render(<Panel value={state} logo={logo} collapsed={collapsed || !!document.fullscreenElement} collapse={collapse}
        send={send} retry={retry} dismiss={dismiss} options={options} inviteLink={inviteLink} openCall={openCall} />);
    }

    function recordChat(message: ChatMessage) {
      if (!state.chat.some(item => item.id === message.id)) update({ chat: [...state.chat.slice(-39), message] });
    }

    type RuntimeUpdate = ConnectionUpdate | { kind: 'invitation_url'; token: string; url?: string };
    function consume(updateMessage: RuntimeUpdate) {
      portAttempts = 0;
      if (updateMessage.kind === 'invitation_url') {
        if (requestBase?.token === updateMessage.token) { requestBase.resolve(updateMessage.url); requestBase = undefined; }
        return;
      }
      if (updateMessage.kind === 'clock') {
        const now = monotonicTime();
        const wall = Date.now();
        const shift = (updateMessage.sentAt - updateMessage.wallAt) - (now - wall);
        sync.clock({ ...updateMessage, offset: updateMessage.offset + shift, measuredAt: updateMessage.measuredAt - shift });
        const clockOffset = updateMessage.offset + shift + now - wall;
        if (Math.abs(clockOffset - (state.clockOffset ?? Infinity)) > 10) update({ clockOffset });
        return;
      }
      if (updateMessage.kind === 'clock_reset') {
        sync.invalidateClock();
        return;
      }
      if (updateMessage.kind === 'connection') {
        sync.connection(updateMessage.status === 'connected');
        if (updateMessage.status === 'idle') {
          sync.clear();
          notice = undefined;
          emojis = [];
          renderEffects();
          update({ status: 'idle', room: undefined, invite: undefined, chat: [], pending: false, message: updateMessage.message, sync: undefined });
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
          if (state.room && state.room.id === event.state.id && event.state.serial >= state.room.serial
            && event.state.playback.revision >= state.room.playback.revision) {
            update({ room: event.state });
            sync.state(event.state);
          }
          break;
        case 'chat': recordChat(event.message); break;
        case 'break_notice':
          notice = event;
          renderEffects();
          ctx.setTimeout(() => {
            if (notice !== event) return;
            notice = undefined;
            renderEffects();
          }, 7000);
          break;
        case 'reaction': {
          const reaction = floatingEmoji(event.emoji);
          emojis = [...emojis.slice(-47), reaction];
          renderEffects();
          ctx.setTimeout(() => {
            emojis = emojis.filter(item => item.id !== reaction.id);
            renderEffects();
          }, emojiLifetime);
          break;
        }
        case 'invite': update({ invite: { token: event.token, expires: event.expires_at_ms } }); break;
        case 'error':
          if (event.id === pendingChat) { pendingChat = undefined; update({ pending: false }); }
          if (!sync.rejected(event.id, event.code)) update({ message: errorText[event.code] });
          if (event.code === 'stale') send({ type: 'sync' });
          break;
        case 'ack':
          if (event.id === pendingChat) { pendingChat = undefined; update({ pending: false }); }
          break;
      }
    }

    function connect() {
      if (ctx.isInvalid) return;
      clearTimeout(reconnect);
      const connection = browser.runtime.connect({ name: 'wogether' });
      port = connection;
      connection.onMessage.addListener(consume);
      connection.onDisconnect.addListener(() => {
        if (port !== connection || ctx.isInvalid) return;
        port = undefined;
        pendingChat = undefined;
        sync.connection(false);
        if (portAttempts >= 8) {
          if (state.room || state.status !== 'idle') update({ status: 'idle', message: 'connectionFailed', pending: false });
          return;
        }
        if (state.room || state.status !== 'idle') update({ status: 'reconnecting', pending: false });
        reconnect = setTimeout(connect, reconnectDelay(portAttempts++));
      });
    }

    function create(media: Media | undefined, kind: 'create' | 'playback_opened' = 'create') {
      if (state.room) return;
      if (!media) {
        update({ message: 'openSupportedVideo' });
        return;
      }
      adapter.refresh();
      const local = adapter.sample();
      const current = sameMedia(local.media, media) && local.readiness === 'ready';
      if (current) adapter.pause();
      post({ kind, media, position: current ? local.position : 0 });
    }

    function labelPlayerControl(button: HTMLButtonElement) {
      const title = state.room ? translate(shell.hidden ? 'expandRoom' : 'collapseRoom') : label;
      if (button.title !== title) {
        button.title = title;
        button.setAttribute('aria-label', title);
      }
      if (state.room) button.setAttribute('aria-expanded', String(!shell.hidden));
      else button.removeAttribute('aria-expanded');
    }

    function activate({ media, nativePlay, variant }: WatchControl) {
      if (variant === 'player-watch' && document.fullscreenElement) {
        void document.exitFullscreen().then(() => {
          if (state.room) collapse(false);
          else create(media?.());
        }, () => { /* The player may have closed fullscreen itself. */ });
        return;
      }
      if (state.room) { collapse(!collapsed); return; }
      if (nativePlay) {
        if (!nativePlay.isConnected || nativePlay.disabled) { markDirty(); return; }
        waitingForPlayback = Date.now() + 20_000;
        post({ kind: 'follow_playback' });
        nativePlay.click();
        markDirty();
      } else if (media) {
        create(media());
      } else {
        options();
      }
    }

    function refreshPage() {
      refresh = undefined;
      sync.reconcile();
      if (waitingForPlayback) {
        const playing = mediaFromUrl(location.href);
        if (Date.now() >= waitingForPlayback) waitingForPlayback = 0;
        else if (playing?.platform === 'netflix') {
          waitingForPlayback = 0;
          create(playing, 'playback_opened');
        }
      }
      if (netflix && netflixPath !== location.pathname) {
        netflixPath = location.pathname;
        netflixAnchor = undefined;
      }
      const placements = netflix ? netflixControls(netflixAnchor) : disney ? disneyControls() : youtubeControls();
      for (const action of placements) {
        if (action.variant === 'player-watch' && action.iconSizeFrom) netflixAnchor = action.iconSizeFrom;
      }
      const targets = new Set(placements.map(({ target }) => target));
      for (const [target, { host, stopFollowing }] of controls) {
        if (!targets.has(target) || !host.isConnected) {
          stopFollowing?.();
          host.remove();
          controls.delete(target);
        }
      }
      for (const action of placements) {
        const { target, placement, iconSizeFrom, playSizeFrom, heightFrom, variant } = action;
        const container = placement === 'append' ? target : target.parentElement;
        if (!container || container.closest('button') || (!iconSizeFrom && container.closest('a'))) continue;
        let control = controls.get(target);
        if (!control || control.action.iconSizeFrom !== iconSizeFrom || control.action.playSizeFrom !== playSizeFrom
            || control.action.variant !== variant) {
          control?.stopFollowing?.();
          control?.host.remove();
          const host = document.createElement('span');
          if (variant) host.classList.add(variant);
          const isolated = host.attachShadow({ mode: 'closed' });
          const button = document.createElement('button');
          button.type = 'button';
          if (variant === 'player-watch') {
            host.classList.add(iconSizeFrom ? 'player-watch-anchored' : 'player-watch-corner');
            labelPlayerControl(button);
            const mark = document.createElement('img');
            mark.src = logo;
            mark.alt = '';
            button.append(mark);
          } else if (iconSizeFrom) {
            host.className = 'compact';
            button.setAttribute('aria-label', label);
            button.title = label;
            const icon = document.createElement('span');
            icon.className = 'icon';
            icon.setAttribute('aria-hidden', 'true');
            button.append(icon);
          } else {
            if (playSizeFrom) host.classList.add('match-play');
            button.textContent = label;
          }
          const css = document.createElement('style');
          css.textContent = watchButtonCss;
          keyboardHosts.add(host);
          button.addEventListener('click', event => {
            event.preventDefault();
            event.stopPropagation();
            const current = controls.get(target);
            if (current) activate(current.action);
          });
          isolated.append(css, button);
          control = { host, button, action };
          controls.set(target, control);
        }
        control.action = action;
        const { host } = control;
        const nativeControl = variant === 'player-watch' ? undefined : iconSizeFrom ?? playSizeFrom;
        if (nativeControl?.offsetWidth) matchControlSize(host, nativeControl, playSizeFrom && metrics ? { label, metrics } : undefined);
        if (variant === 'youtube-watch') {
          const height = heightFrom?.offsetHeight;
          const value = height ? `${height}px` : '';
          if (host.style.getPropertyValue('--watch-control-height') !== value) host.style.setProperty('--watch-control-height', value);
        }
        if (placement === 'before' && target.previousElementSibling !== host) target.before(host);
        if (placement === 'after' && target.nextElementSibling !== host) target.after(host);
        if (placement === 'append' && host.parentElement !== target) target.append(host);
        if (variant === 'player-watch' && iconSizeFrom && !control.stopFollowing) {
          control.stopFollowing = followNetflixControl(host, iconSizeFrom);
        }
      }
    }

    function markDirty() { refresh ??= setTimeout(refreshPage, 220); }
    const observer = new MutationObserver(() => {
      if (document.body && shell.parentElement !== document.body) {
        document.body.append(shell);
        restoreComposerFocus();
      }
      markDirty();
    });
    observer.observe(document.documentElement, netflix || disney ? { subtree: true, childList: true } : {
      subtree: true, childList: true, attributeFilter: ['href', 'hidden'],
    });
    const toggleRoomPanel = (message: unknown, sender: Browser.runtime.MessageSender,
      respond: (handled: boolean) => void) => {
      if (message !== 'toggle-room-panel' || sender.id !== browser.runtime.id || !state.room) return;
      collapse(!collapsed);
      respond(true);
    };
    browser.runtime.onMessage.addListener(toggleRoomPanel);
    ctx.addEventListener(window, 'popstate', markDirty);
    ctx.addEventListener(window, 'wxt:locationchange', markDirty);
    ctx.addEventListener(window, 'resize', markDirty);
    if (netflix) ctx.addEventListener(document, 'pointerover', () => {
      if (!netflixAnchor?.isConnected && location.pathname.startsWith('/watch/')) markDirty();
    });
    ctx.addEventListener(document, 'yt-navigate-finish', markDirty);
    ctx.addEventListener(document, 'fullscreenchange', fullscreenChanged);
    ctx.addEventListener(window, 'pageshow', ({ persisted }) => {
      if (!port) { portAttempts = 0; connect(); }
      else if (persisted) sync.wake();
      markDirty();
    });
    ctx.addEventListener(document, 'visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        if (!port && portAttempts >= 8) { portAttempts = 0; connect(); }
        sync.wake();
      } else {
        sync.reconcile();
      }
    });
    ctx.addEventListener(window, 'online', () => {
      if (!port) { portAttempts = 0; connect(); }
      sync.wake();
    });
    ctx.onInvalidated(() => {
      clearTimeout(reconnect);
      clearTimeout(refresh);
      observer.disconnect();
      browser.runtime.onMessage.removeListener(toggleRoomPanel);
      port?.disconnect();
      sync.clear();
      adapter.destroy();
      root.unmount();
      shell.remove();
      effectsRoot.unmount();
      effectsHost.remove();
      for (const { host, stopFollowing } of controls.values()) {
        stopFollowing?.();
        host.remove();
      }
    });
    void preferences().then(value => update({ diagnostics: value.diagnostics }));
    connect();
    refreshPage();
  },
});
