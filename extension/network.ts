import type { ClientFrame, Command, Event, Media, ReactionEmoji } from './protocol/generated';

export const VERSION = 1;
const TOKEN = /^[0-9a-f]{64}$/;
const ROOM_ID = /^[0-9a-f]{32}$/;
const MEMBER_ID = /^[0-9a-f]{24}$/;
const READINESS = ['initializing', 'ready', 'buffering', 'seeking', 'advertisement', 'transition', 'playback_error', 'disconnected'];
const PHASES = ['waiting', 'paused', 'blocked', 'scheduled', 'playing'];
export const reactions = {
  heart: '❤️', laugh: '😂', fire: '🔥', clap: '👏', surprise: '😮', party: '🎉',
} satisfies Record<ReactionEmoji, string>;

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function integer(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function matches(value: unknown, pattern: RegExp): value is string {
  return typeof value === 'string' && pattern.test(value);
}

export function normalizeBackend(value: string): string {
  const url = new URL(value.trim());
  const local = ['localhost', '127.0.0.1'].includes(url.hostname);
  if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && local))
      || url.username || url.password || url.search || url.hash || url.pathname !== '/') {
    throw new Error('Enter an HTTPS server origin, or an HTTP loopback origin for local development.');
  }
  return url.origin;
}

export function invitation(value: string): { backend: string; token: string } {
  const url = new URL(value.trim());
  const token = url.hash.slice(1);
  if (url.pathname !== '/join' || url.search || url.username || url.password || !TOKEN.test(token)) {
    throw new Error('Enter a valid Wogether invitation link.');
  }
  return { backend: normalizeBackend(url.origin), token };
}

export function mediaFromUrl(value: string, allowNetflixTitle = false): Media | undefined {
  const url = new URL(value);
  if (url.origin === 'https://www.netflix.com') {
    const result = url.pathname.match(allowNetflixTitle ? /^\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?(?:watch|title)\/(\d{6,12})\/?$/ : /^\/watch\/(\d{6,12})\/?$/);
    if (result?.[1]) return { platform: 'netflix', id: result[1] };
    if (allowNetflixTitle && url.pathname === '/browse') {
      const detail = url.searchParams.get('jbv');
      if (detail && /^\d{6,12}$/.test(detail)) return { platform: 'netflix', id: detail };
    }
  }
  if (url.origin === 'https://www.youtube.com' && url.pathname === '/watch') {
    const id = url.searchParams.get('v');
    if (id && /^[\w-]{11}$/.test(id)) return { platform: 'youtube', id };
  }
}

export function mediaUrl(media: Media): string {
  return media.platform === 'netflix'
    ? `https://www.netflix.com/watch/${media.id}`
    : `https://www.youtube.com/watch?v=${media.id}`;
}

export function sameMedia(a?: Media, b?: Media): boolean {
  return !!a && !!b && a.platform === b.platform && a.id === b.id;
}

export function credential(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(32)), byte => byte.toString(16).padStart(2, '0')).join('');
}

export function frame(command: Command, id: string = crypto.randomUUID()): ClientFrame {
  return { v: VERSION, id, command };
}

export function openSocket(backend: string): WebSocket {
  const url = new URL('/api/watch/socket', normalizeBackend(backend));
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  return new WebSocket(url, ['wogether.v1', 'watch-together.v1']);
}

function validMedia(value: unknown): boolean {
  return record(value) && (value.platform === 'netflix' && matches(value.id, /^\d{6,12}$/)
    || value.platform === 'youtube' && matches(value.id, /^[\w-]{11}$/));
}

function validBreak(value: unknown): boolean {
  if (!record(value) || !matches(value.id, MEMBER_ID) || !matches(value.planner_id, MEMBER_ID)
      || typeof value.planner_name !== 'string' || value.planner_name.length > 64
      || ![null, 0, 1, 5, 10, 20].includes(value.delay_minutes as number | null)
      || !(value.note === null || typeof value.note === 'string' && value.note.length <= 480)
      || typeof value.active !== 'boolean'
      || !(value.starts_at_ms === null || integer(value.starts_at_ms))
      || !(value.ends_at_ms === null || integer(value.ends_at_ms))) return false;
  const end = value.end;
  return record(end) && (end.type === 'manual' || end.type === 'until_host_resumes'
    || end.type === 'timed' && integer(end.minutes) && [5, 10, 15, 20].includes(end.minutes));
}

function validRoom(value: unknown): boolean {
  if (!record(value) || !matches(value.id, ROOM_ID) || !matches(value.host_id, MEMBER_ID)
      || !integer(value.serial) || !integer(value.created_at_ms) || !validMedia(value.media)) return false;
  const { playback, settings, participants } = value;
  return (value.break_plan == null || validBreak(value.break_plan))
    && (value.password_required === undefined || typeof value.password_required === 'boolean')
    && (value.calls_enabled === undefined || typeof value.calls_enabled === 'boolean')
    && record(playback) && ['play', 'pause'].includes(String(playback.intent))
    && PHASES.includes(String(playback.phase)) && integer(playback.revision) && integer(playback.at_ms)
    && integer(playback.position_ms) && playback.position_ms <= 86_400_000
    && (playback.operation === null || typeof playback.operation === 'string')
    && record(settings) && typeof settings.strict === 'boolean' && typeof settings.host_only === 'boolean'
    && integer(settings.capacity) && settings.capacity >= 2 && settings.capacity <= 16
    && integer(settings.lifetime_minutes) && settings.lifetime_minutes >= 15 && settings.lifetime_minutes <= 720
    && Array.isArray(participants) && participants.length <= 16 && participants.every(member => record(member)
      && matches(member.id, MEMBER_ID) && typeof member.name === 'string' && member.name.length <= 64
      && READINESS.includes(String(member.readiness)) && typeof member.typing === 'boolean');
}

function validChat(message: unknown): boolean {
  return record(message) && matches(message.id, MEMBER_ID) && integer(message.at_ms)
    && (message.participant_id === null || matches(message.participant_id, MEMBER_ID))
    && (message.name === null || typeof message.name === 'string' && message.name.length <= 64)
    && typeof message.body === 'string' && message.body.length <= 800;
}

export const errorText: Record<string, string> = {
  invalid: 'The server rejected that request.',
  version: 'This extension and server use different protocol versions.',
  unauthorized: 'The room session is no longer authorized.',
  forbidden: 'Only the host can do that.',
  expired: 'This room or invitation has expired.',
  capacity: 'The room or server is full.',
  stale: 'Playback changed before your command arrived. The room was refreshed.',
  rate_limited: 'Too many requests. Wait a moment and try again.',
  unavailable: 'The room service is unavailable.',
  break_pending: 'This room already has a planned break.',
  break_active: 'Playback is paused for the room break.',
  password_required: 'This room requires a password.',
  incorrect_password: 'That room password is incorrect.',
  banned: 'This IP address is blocked by the room server.',
  creation_disabled: 'New rooms are disabled on this server.',
};

export function serverEvent(raw: unknown): Event | undefined {
  if (typeof raw !== 'string' || raw.length > 64 * 1024) return;
  try {
    const message: unknown = JSON.parse(raw);
    if (!record(message) || message.v !== VERSION || !record(message.event)) return;
    const event = message.event;
    let valid: boolean;
    switch (event.type) {
      case 'welcome': valid = matches(event.participant_id, MEMBER_ID) && validRoom(event.state)
        && Array.isArray(event.history) && event.history.length <= 40 && event.history.every(validChat); break;
      case 'state': valid = validRoom(event.state); break;
      case 'call_access': {
        if (typeof event.url !== 'string' || event.url.length > 2048) return;
        const endpoint = new URL(event.url);
        valid = typeof event.id === 'string'
          && matches(event.token, /^[A-Za-z0-9_-]{1,4096}\.[A-Za-z0-9_-]{1,4096}\.[A-Za-z0-9_-]{1,128}$/)
          && (endpoint.protocol === 'wss:' || endpoint.protocol === 'ws:' && ['localhost', '127.0.0.1', '[::1]'].includes(endpoint.hostname))
          && !endpoint.username && !endpoint.password && !endpoint.search && !endpoint.hash && endpoint.pathname === '/';
        break;
      }
      case 'chat': valid = validChat(event.message); break;
      case 'reaction': valid = typeof event.emoji === 'string' && Object.hasOwn(reactions, event.emoji); break;
      case 'break_notice': valid = typeof event.kind === 'string'
        && ['scheduled', 'started', 'ended', 'cancelled'].includes(event.kind) && validBreak(event.plan); break;
      case 'pong': valid = integer(event.server_ms) && integer(event.client_ms); break;
      case 'ack': valid = typeof event.id === 'string' && (event.revision === null || integer(event.revision)); break;
      case 'invite': valid = matches(event.token, TOKEN) && integer(event.expires_at_ms); break;
      case 'error': valid = (event.id === null || typeof event.id === 'string')
        && typeof event.code === 'string' && Object.hasOwn(errorText, event.code); break;
      case 'closed': valid = typeof event.reason === 'string' && event.reason.length < 240; break;
      default: valid = false;
    }
    if (valid) return event as Event;
  } catch { /* Invalid server frames cannot change room state. */ }
}

export function reconnectDelay(attempt: number, random = Math.random()): number {
  return Math.round(Math.min(8000, 350 * 2 ** Math.min(6, attempt)) * (0.7 + random * 0.5));
}
