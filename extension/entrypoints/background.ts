import { browser } from 'wxt/browser';
import type { ScriptPublicPath } from 'wxt/utils/inject-script';
import type { Command, Media, Platform } from '../protocol/generated';
import { credential, invitation, mediaFromUrl, normalizeBackend } from '../network';
import { RoomConnection } from '../room-connection';
import { hasRoomSessions, preferences, privacyAccepted, privacyConsentKey, profileAvatarKey, profileNameKey, saveSession, tabSession } from '../storage';
import { validProfileName } from '../profile';
import { CallWindows } from '../call-windows';

export type Control = Exclude<Command, { type: 'create' | 'join' | 'resume' | 'ping' | 'call_access' }>;
export type TabRequest =
  | { kind: 'create'; media: Media; position: number }
  | { kind: 'follow_playback' }
  | { kind: 'playback_opened'; media: Media; position: number }
  | { kind: 'command'; command: Control; id?: string }
  | { kind: 'clock_refresh' }
  | { kind: 'options' }
  | { kind: 'open_call' }
  | { kind: 'invitation_url'; token: string };

const PLATFORMS: Record<string, Platform> = {
  'https://www.netflix.com': 'netflix',
  'https://www.youtube.com': 'youtube',
  'https://www.disneyplus.com': 'disney',
};

function invitationAddress(url?: string) {
  if (!url) return;
  try { return invitation(url); } catch { return; }
}

interface ContentScript { matches?: string[]; js?: ScriptPublicPath[]; css?: string[]; world?: 'ISOLATED' | 'MAIN' }

// Chrome leaves open pages without content scripts after an update. Main-world scripts stay with the page.
async function restoreOpenPages() {
  for (const script of (browser.runtime.getManifest().content_scripts ?? []) as ContentScript[]) {
    if (script.world === 'MAIN' || !script.matches) continue;
    for (const tab of await browser.tabs.query({ url: script.matches })) {
      if (tab.id === undefined) continue;
      const target = { tabId: tab.id };
      try {
        if (script.css) await browser.scripting.insertCSS({ target, files: script.css });
        if (script.js) await browser.scripting.executeScript({ target, files: script.js });
      } catch { /* The tab closed or withholds site access. */ }
    }
  }
}

export default defineBackground(() => {
  // Updating clears room sessions, so a downloaded update waits until no tab is in a room.
  let updateReady = false;
  const applyUpdate = async () => {
    if (updateReady && !await hasRoomSessions()) browser.runtime.reload();
  };
  browser.runtime.onUpdateAvailable.addListener(() => {
    updateReady = true;
    void applyUpdate();
  });
  browser.storage.onChanged.addListener((_changes, area) => {
    if (area === 'session') void applyUpdate();
  });
  const optionsUrl = browser.runtime.getURL('/options.html');
  browser.runtime.onInstalled.addListener(({ reason }) => {
    if (reason === 'update') void restoreOpenPages();
    // The privacy notice must be seen and accepted before Wogether contacts a room server.
    if (reason === 'install') void browser.tabs.create({ url: optionsUrl });
  });

  const pendingPlayback = new Map<number, number>();
  const openingInvitations = new Set<number>();
  const calls = new CallWindows();

  async function openInvitation(tab: number, url: string) {
    if (openingInvitations.has(tab)) return;
    openingInvitations.add(tab);
    try {
      const current = await browser.webNavigation.getFrame({ tabId: tab, frameId: 0 });
      if (current?.url !== url || current.errorOccurred) return;
      await browser.tabs.update(tab, { url: `${optionsUrl}#${encodeURIComponent(url)}` });
    } finally {
      openingInvitations.delete(tab);
    }
  }

  const inviteFilter = { url: [
    { schemes: ['https'], pathEquals: '/join' },
    { schemes: ['http'], hostEquals: 'localhost', pathEquals: '/join' },
    { schemes: ['http'], hostEquals: '127.0.0.1', pathEquals: '/join' },
  ] };
  function onInvitationNavigation({ frameId, tabId, url, transitionQualifiers }: {
    frameId: number; tabId: number; url: string; transitionQualifiers?: string[];
  }) {
    if (frameId !== 0 || transitionQualifiers?.includes('forward_back') || !invitationAddress(url)) return;
    void openInvitation(tabId, url).catch(() => { /* The invitation tab may have closed. */ });
  }
  browser.webNavigation.onCommitted.addListener(onInvitationNavigation, inviteFilter);
  browser.webNavigation.onReferenceFragmentUpdated.addListener(onInvitationNavigation, inviteFilter);

  browser.tabs.onRemoved.addListener(tab => {
    pendingPlayback.delete(tab);
    calls.end(tab);
    void saveSession(tab);
  });
  browser.runtime.onConnect.addListener(port => {
    if (port.name === 'wogether-call') {
      calls.connect(port);
      return;
    }
    const tab = port.sender?.tab?.id;
    const url = port.sender?.url;
    const platform = url ? PLATFORMS[new URL(url).origin] : undefined;
    if (port.name !== 'wogether' || tab === undefined || !url || !platform || port.sender?.frameId !== 0) {
      port.disconnect();
      return;
    }
    let connection: RoomConnection | undefined;
    let alive = true;
    let generation = 0;
    let profileEnabled = false;
    let profileSync = 0;
    async function publishProfile() {
      if (!profileEnabled || !connection) return;
      const current = connection;
      const revision = ++profileSync;
      const [{ name, avatar }, accepted] = await Promise.all([preferences(), privacyAccepted()]);
      if (alive && accepted && current === connection && profileEnabled && revision === profileSync && validProfileName(name)) {
        current.send({ type: 'update_profile', name, avatar });
      }
    }
    const connect = (backend: string, auth: Extract<Command, { type: 'create' | 'resume' }>) => {
      const current = ++generation;
      profileEnabled = false;
      connection?.stop();
      connection = new RoomConnection(backend, auth, update => {
        if (!alive || generation !== current) return;
        if (update.kind === 'event') {
          const event = update.event;
          if (event.type === 'call_access') {
            calls.response(tab, event);
            return;
          }
          if (event.type === 'error' && calls.response(tab, event)) return;
          if (event.type === 'welcome' || event.type === 'state') {
            calls.update(tab, port, event.state, id => connection?.send({ type: 'call_access' }, id));
          }
        } else if (update.kind === 'connection' && update.status === 'reconnecting') {
          profileEnabled = false;
          calls.suspend(tab, port);
        }
        if (update.kind === 'event' && update.event.type === 'welcome') {
          profileEnabled = update.event.state.profile_enabled === true;
          void saveSession(tab, { backend, credential: auth.credential, roomId: update.event.state.id }).then(() => {
            if (alive && current === generation) {
              port.postMessage(update);
              void publishProfile();
            }
          });
          return;
        }
        if (update.kind === 'connection' && update.status === 'idle') {
          calls.end(tab, port);
          connection = undefined;
          profileEnabled = false;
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
      void Promise.all([preferences(), privacyAccepted()]).then(async ([{ backend, name }, accepted]) => {
        if (!alive || revision !== generation) return;
        if (!accepted) {
          port.postMessage({ kind: 'connection', status: 'idle', message: 'acceptPrivacyFirst' });
          return;
        }
        try {
          const origin = normalizeBackend(backend);
          if (!await browser.permissions.contains({ origins: [`${origin}/*`] })) throw new Error();
          if (!alive || revision !== generation) return;
          connect(origin, { type: 'create', credential: credential(), name, media, position_ms: Math.round(position * 1000) });
        } catch {
          if (alive && revision === generation) port.postMessage({
            kind: 'connection', status: 'idle', message: 'authorizeServerFirst',
          });
        }
      });
    };
    const followPlayback = (media: Media | undefined, position: number) => {
      if (media?.platform !== 'netflix' || (pendingPlayback.get(tab) ?? 0) <= Date.now()) return false;
      create(media, position);
      return true;
    };

    void Promise.all([tabSession(tab), privacyAccepted()]).then(([session, accepted]) => {
      if (!alive || generation !== 0) return;
      if (session && accepted) connect(session.backend, { type: 'resume', credential: session.credential, room_id: session.roomId });
      else if (!followPlayback(mediaFromUrl(url), 0)) port.postMessage({ kind: 'connection', status: 'idle' });
    });
    // Withdrawing consent leaves the room, as if the participant had selected Leave.
    const onPreferencesChange = (changes: Record<string, { newValue?: unknown }>, area: string) => {
      if (area !== 'local') return;
      if (privacyConsentKey in changes && !changes[privacyConsentKey]?.newValue) connection?.send({ type: 'leave' });
      else if (profileNameKey in changes || profileAvatarKey in changes) void publishProfile();
    };
    browser.storage.onChanged.addListener(onPreferencesChange);
    port.onDisconnect.addListener(() => {
      alive = false;
      browser.storage.onChanged.removeListener(onPreferencesChange);
      calls.suspend(tab, port);
      connection?.stop();
    });
    port.onMessage.addListener((request: TabRequest) => {
      if (!request || typeof request !== 'object') return;
      if (request.kind === 'options') {
        void browser.runtime.openOptionsPage();
      } else if (request.kind === 'open_call') {
        void calls.open(tab);
      } else if (request.kind === 'invitation_url' && /^[a-f0-9]{64}$/.test(request.token)) {
        void tabSession(tab).then(session => {
          if (alive) port.postMessage({ kind: 'invitation_url', token: request.token,
            url: session ? `${session.backend}/join#${request.token}` : undefined });
        });
      } else if (request.kind === 'clock_refresh') {
        connection?.refreshClock();
      } else if (request.kind === 'command' && (request.command as Command)?.type !== 'call_access') {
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
