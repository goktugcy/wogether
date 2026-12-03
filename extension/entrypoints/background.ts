import { browser } from 'wxt/browser';
import type { Command, Media } from '../protocol/generated';
import { credential, invitation, mediaFromUrl, normalizeBackend } from '../network';
import { RoomConnection } from '../room-connection';
import { preferences, saveSession, tabSession } from '../storage';

export type Control = Exclude<Command, { type: 'create' | 'join' | 'resume' | 'ping' }>;
export type TabRequest =
  | { kind: 'create'; media: Media; position: number }
  | { kind: 'follow_playback' }
  | { kind: 'playback_opened'; media: Media; position: number }
  | { kind: 'command'; command: Control; id?: string }
  | { kind: 'options' }
  | { kind: 'invitation_url'; token: string };

function invitationAddress(url?: string) {
  if (!url) return;
  try { return invitation(url); } catch { return; }
}

export default defineBackground(() => {
  const pendingPlayback = new Map<number, number>();
  const openingInvitations = new Set<number>();
  const optionsUrl = browser.runtime.getURL('/options.html');

  async function openInvitation(tab: number, url: string) {
    if (openingInvitations.has(tab)) return;
    openingInvitations.add(tab);
    try {
      const current = await browser.tabs.get(tab);
      if ((current.pendingUrl ?? current.url) !== url) return;
      await browser.tabs.update(tab, { url: `${optionsUrl}#${encodeURIComponent(url)}` });
    } finally {
      openingInvitations.delete(tab);
    }
  }

  browser.tabs.onUpdated.addListener((tab, change, current) => {
    const url = change.url ?? (change.status === 'complete' ? current.url : undefined);
    const invite = invitationAddress(url);
    if (!url || !invite) return;
    void browser.permissions.contains({ origins: [`${invite.backend}/*`] }).then(allowed => {
      if (allowed) return openInvitation(tab, url);
    }).catch(() => { /* The invitation tab may have closed. */ });
  });

  browser.action.onClicked.addListener(async tab => {
    const invite = invitationAddress(tab.url);
    if (tab.id !== undefined && tab.url && invite) {
      try {
        await browser.permissions.request({ origins: [`${invite.backend}/*`] });
      } catch { /* The invitation page offers an explicit permission button. */ }
      await openInvitation(tab.id, tab.url).catch(() => {});
      return;
    }

    if (tab.id !== undefined && tab.url && ['https://www.netflix.com', 'https://www.youtube.com'].includes(new URL(tab.url).origin)) {
      try {
        if (await browser.tabs.sendMessage(tab.id, 'toggle-room-panel') === true) return;
      } catch { /* The video page may not have connected yet. */ }
    }
    void browser.tabs.create({ url: optionsUrl });
  });
  browser.tabs.onRemoved.addListener(tab => {
    pendingPlayback.delete(tab);
    void saveSession(tab);
  });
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
    const platform = new URL(url).hostname === 'www.netflix.com' ? 'netflix' : 'youtube';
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

    const create = (media: Media, position: number) => {
      if (connection || media?.platform !== platform) return;
      pendingPlayback.delete(tab);
      const revision = ++generation;
      void preferences().then(async ({ backend, name }) => {
        if (!alive || revision !== generation) return;
        try {
          const origin = normalizeBackend(backend);
          if (!await browser.permissions.contains({ origins: [`${origin}/*`] })) throw new Error();
          if (!alive || revision !== generation) return;
          connect(origin, { type: 'create', credential: credential(), name, media, position_ms: Math.round(position * 1000) });
        } catch {
          if (alive && revision === generation) port.postMessage({
            kind: 'connection', status: 'idle', message: 'Open Settings and authorize your room server first.',
          });
        }
      });
    };
    const followPlayback = (media: Media | undefined, position: number) => {
      if (media?.platform !== 'netflix' || (pendingPlayback.get(tab) ?? 0) <= Date.now()) return false;
      create(media, position);
      return true;
    };

    void tabSession(tab).then(session => {
      if (!alive || generation !== 0) return;
      if (session) connect(session.backend, { type: 'resume', credential: session.credential, room_id: session.roomId });
      else if (!followPlayback(mediaFromUrl(url), 0)) port.postMessage({ kind: 'connection', status: 'idle' });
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
      } else if (request.kind === 'follow_playback' && platform === 'netflix' && !connection) {
        pendingPlayback.set(tab, Date.now() + 20_000);
      } else if (request.kind === 'playback_opened') {
        followPlayback(request.media, request.position);
      } else if (request.kind === 'create') {
        create(request.media, request.position);
      }
    });
  });
});
