import { browser } from 'wxt/browser';
import type { Command, Media } from '../protocol/generated';
import { credential, invitation, normalizeBackend } from '../network';
import { RoomConnection } from '../room-connection';
import { preferences, saveSession, tabSession } from '../storage';

export type Control = Exclude<Command, { type: 'create' | 'join' | 'resume' | 'ping' }>;
export type TabRequest =
  | { kind: 'create'; media: Media; position: number }
  | { kind: 'command'; command: Control; id?: string }
  | { kind: 'options' }
  | { kind: 'invitation_url'; token: string };

export default defineBackground(() => {
  browser.action.onClicked.addListener(tab => {
    let hash = '';
    try {
      if (tab.url) {
        invitation(tab.url);
        hash = `#${encodeURIComponent(tab.url)}`;
      }
    } catch { /* Open settings when the current tab does not hold an invitation. */ }
    void browser.tabs.create({ url: browser.runtime.getURL('/options.html') + hash });
  });
  browser.tabs.onRemoved.addListener(tab => { void saveSession(tab); });
  browser.runtime.onConnect.addListener(port => {
    const tab = port.sender?.tab?.id;
    const url = port.sender?.url;
    if (port.name !== 'watch-together' || tab === undefined || !url || port.sender?.frameId !== 0
        || !['https://www.netflix.com', 'https://www.youtube.com'].includes(new URL(url).origin)) {
      port.disconnect();
      return;
    }
    let connection: RoomConnection | undefined;
    let alive = true;
    let generation = 0;
    const connect = (backend: string, auth: Extract<Command, { type: 'create' | 'resume' }>) => {
      const current = ++generation;
      connection?.stop();
      connection = new RoomConnection(backend, auth, update => {
        if (!alive || generation !== current) return;
        if (update.kind === 'event' && update.event.type === 'welcome') {
          void saveSession(tab, { backend, credential: auth.credential, roomId: update.event.state.id }).then(() => {
            if (alive && current === generation) port.postMessage(update);
          });
          return;
        }
        if (update.kind === 'connection' && update.status === 'idle') {
          connection = undefined;
          void saveSession(tab);
        }
        port.postMessage(update);
      });
      connection.start();
    };

    void tabSession(tab).then(session => {
      if (!alive || generation !== 0) return;
      if (session) connect(session.backend, { type: 'resume', credential: session.credential, room_id: session.roomId });
      else port.postMessage({ kind: 'connection', status: 'idle' });
    });
    port.onDisconnect.addListener(() => {
      alive = false;
      connection?.stop();
    });
    port.onMessage.addListener((request: TabRequest) => {
      if (!request || typeof request !== 'object') return;
      if (request.kind === 'options') {
        void browser.runtime.openOptionsPage();
      } else if (request.kind === 'invitation_url' && /^[a-f0-9]{64}$/.test(request.token)) {
        void tabSession(tab).then(session => {
          if (alive) port.postMessage({ kind: 'invitation_url', token: request.token,
            url: session ? `${session.backend}/join#${request.token}` : undefined });
        });
      } else if (request.kind === 'command') {
        connection?.send(request.command, request.id);
      } else if (request.kind === 'create' && !connection) {
        const platform = new URL(url).hostname === 'www.netflix.com' ? 'netflix' : 'youtube';
        if (!request.media || request.media.platform !== platform) return;
        const revision = ++generation;
        void preferences().then(async ({ backend, name }) => {
          if (!alive || revision !== generation) return;
          try {
            const origin = normalizeBackend(backend);
            if (!await browser.permissions.contains({ origins: [`${origin}/*`] })) throw new Error();
            if (!alive || revision !== generation) return;
            connect(origin, { type: 'create', credential: credential(), name, media: request.media, position_ms: Math.round(request.position * 1000) });
          } catch {
            if (alive) port.postMessage({ kind: 'connection', status: 'idle', message: 'Open Settings and authorize your room server first.' });
          }
        });
      }
    });
  });
});
