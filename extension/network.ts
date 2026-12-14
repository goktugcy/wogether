import { browser } from 'wxt/browser';
import type { ClientFrame, Command, ErrorCode, Event, Media } from './protocol/generated';
import { translate as t, type MessageKey } from './i18n';
import { reactionText } from './reactions';

export const VERSION = 1;
const TOKEN = /^[0-9a-f]{64}$/;
const ROOM_ID = /^[0-9a-f]{32}$/;
const MEMBER_ID = /^[0-9a-f]{24}$/;
const DISNEY_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const READINESS = ['initializing', 'ready', 'buffering', 'seeking', 'advertisement', 'transition', 'playback_error', 'disconnected'];
const PHASES = ['waiting', 'paused', 'blocked', 'scheduled', 'playing'];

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
    throw new Error(t('httpsServerRequired'));
  }
  return url.origin;
}

export async function requestAccess(origin: string) {
  const allowed = await browser.permissions.request({ origins: [`${origin}/*`] });
  if (!allowed) throw new Error(t('permissionDeclined'));
}

export async function verifyServer(origin: string) {
  const response = await fetch(`${origin}/api/watch`, {
    credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(6000),
  });
  const service = await response.json();
  if (!response.ok || !['wogether', 'watch-together'].includes(service?.service) || service.version !== VERSION
      || service.websocket_path !== '/api/watch/socket') throw new Error(t('unsupportedServer'));
}

export function invitation(value: string): { backend: string; token: string } {
  const url = new URL(value.trim());
  const token = url.hash.slice(1);
  if (url.pathname !== '/join' || url.search || url.username || url.password || !TOKEN.test(token)) {
    throw new Error(t('invalidInvitation'));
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
  if (url.origin === 'https://www.disneyplus.com') {
    const id = url.pathname.match(/^\/(?:[a-z]{2}(?:-(?:[a-z]{2}|\d{3}))?\/)?play\/([\da-f-]{36})\/?$/i)?.[1]?.toLowerCase();
    if (id && DISNEY_ID.test(id)) return { platform: 'disney', id };
  }
}

export function mediaUrl(media: Media): string {
  switch (media.platform) {
    case 'netflix': return `https://www.netflix.com/watch/${media.id}`;
    case 'youtube': return `https://www.youtube.com/watch?v=${media.id}`;
    case 'disney': return `https://www.disneyplus.com/play/${media.id}`;
  }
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
    || value.platform === 'youtube' && matches(value.id, /^[\w-]{11}$/)
    || value.platform === 'disney' && matches(value.id, DISNEY_ID));
}

function validBreak(value: unknown): boolean {
  if (!record(value) || !matches(value.id, MEMBER_ID) || !matches(value.planner_id, MEMBER_ID)
      || typeof value.planner_name !== 'string' || value.planner_name.length > 64
      || !(value.delay_minutes === null || breakMinutes(value.delay_minutes, 0))
      || !(value.note === null || typeof value.note === 'string' && value.note.length <= 480)
      || typeof value.active !== 'boolean'
      || !(value.starts_at_ms === null || integer(value.starts_at_ms))
      || !(value.ends_at_ms === null || integer(value.ends_at_ms))) return false;
  const end = value.end;
  return record(end) && (end.type === 'manual' || end.type === 'until_host_resumes'
    || end.type === 'timed' && breakMinutes(end.minutes, 1));
}

export const MAX_BREAK_MINUTES = 120;

export function breakMinutes(value: unknown, minimum: number): value is number {
  return integer(value) && value >= minimum && value <= MAX_BREAK_MINUTES;
}

function validRoom(value: unknown): boolean {
  if (!record(value) || !matches(value.id, ROOM_ID) || !matches(value.host_id, MEMBER_ID)
      || !integer(value.serial) || !integer(value.created_at_ms) || !validMedia(value.media)) return false;
  const { playback, settings, participants } = value;
  return (value.break_plan == null || validBreak(value.break_plan))
    && (value.sync_engine === undefined || integer(value.sync_engine))
    && (value.sync_mode === undefined || ['strict', 'adaptive', 'continuous'].includes(String(value.sync_mode)))
    && (value.recovery_pause === undefined || typeof value.recovery_pause === 'boolean')
    && (value.profile_enabled === undefined || typeof value.profile_enabled === 'boolean')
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
      && (member.avatar === undefined || (typeof member.avatar === 'string' && member.avatar.length <= 32))
      && READINESS.includes(String(member.readiness)) && typeof member.typing === 'boolean');
}

function validChat(message: unknown): boolean {
  return record(message) && matches(message.id, MEMBER_ID) && integer(message.at_ms)
    && (message.participant_id === null || matches(message.participant_id, MEMBER_ID))
    && (message.name === null || typeof message.name === 'string' && message.name.length <= 64)
    && (message.departed_name === undefined || (message.participant_id === null
      && typeof message.departed_name === 'string' && message.departed_name.length > 0 && message.departed_name.length <= 64))
    && typeof message.body === 'string' && message.body.length <= 800;
}

export const errorText: Record<ErrorCode, MessageKey> = {
  invalid: 'errorInvalid',
  version: 'errorVersion',
  unauthorized: 'errorUnauthorized',
  forbidden: 'errorForbidden',
  expired: 'errorExpired',
  capacity: 'errorCapacity',
  stale: 'errorStale',
  rate_limited: 'errorRateLimited',
  unavailable: 'errorUnavailable',
  break_pending: 'errorBreakPending',
  break_active: 'errorBreakActive',
  password_required: 'roomPasswordRequired',
  incorrect_password: 'roomPasswordIncorrect',
  banned: 'errorBanned',
  creation_disabled: 'errorCreationDisabled',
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
      case 'reaction': valid = typeof event.emoji === 'string' && reactionText(event.emoji) !== undefined; break;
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
