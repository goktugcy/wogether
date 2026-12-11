import { PLAYER_REQUEST, PLAYER_RESPONSE } from '../adapters/player-bridge';

interface MediaPlayer {
  play(): unknown;
  pause(): unknown;
  seek(milliseconds: number): unknown;
  timeline?: { info?: { playheadPositionMs?: unknown; programDurationMs?: unknown } };
}
interface PlayerElement extends Element {
  mediaPlayer?: Partial<MediaPlayer>;
  getPlayheadPositionMs?(): unknown;
}

const PLAY_PATH = /^\/(?:[a-z]{2}(?:-(?:[a-z]{2}|\d{3}))?\/)?play\/[\da-f-]{36}\/?$/i;
let element: PlayerElement | undefined;

// The player is a web component, and Disney+ can mount it inside other components' open shadow roots.
function findPlayer(root: Document | ShadowRoot): PlayerElement | undefined {
  const direct = root.querySelector<PlayerElement>('disney-web-player');
  if (direct) return direct;
  for (const node of root.querySelectorAll('*')) {
    const nested = node.shadowRoot && findPlayer(node.shadowRoot);
    if (nested) return nested;
  }
}

function milliseconds(value: unknown) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function controllable(player?: Partial<MediaPlayer>): player is MediaPlayer {
  return typeof player?.play === 'function' && typeof player.pause === 'function' && typeof player.seek === 'function';
}

function activePlayer() {
  if (!element?.isConnected) element = findPlayer(document);
  const player = element?.mediaPlayer;
  if (!element || !controllable(player)) return;
  const position = milliseconds(element.getPlayheadPositionMs?.()) ?? milliseconds(player.timeline?.info?.playheadPositionMs);
  const duration = milliseconds(player.timeline?.info?.programDurationMs);
  if (position !== undefined && duration) return { player, position, duration };
}

export default defineContentScript({
  matches: ['https://www.disneyplus.com/*'],
  world: 'MAIN',
  runAt: 'document_start',
  main() {
    window.addEventListener(PLAYER_REQUEST, (event: Event) => {
      if (!(event instanceof CustomEvent) || typeof event.detail !== 'string' || event.detail.length > 250
          || !PLAY_PATH.test(location.pathname)) return;
      try {
        const { id, op, seconds } = JSON.parse(event.detail);
        if (typeof id !== 'string' || !/^[\w-]{1,64}$/.test(id)
            || !['probe', 'state', 'play', 'pause', 'seek'].includes(op)) return;
        const active = activePlayer();
        if (!active) return;
        const { player, position, duration } = active;
        if (op === 'seek') {
          if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0 || seconds > 86_400) return;
          player.seek(Math.min(seconds * 1000, Math.max(0, duration - 1000)));
        }
        if (op === 'play') void Promise.resolve(player.play()).catch(() => { /* The isolated adapter retries. */ });
        if (op === 'pause') void Promise.resolve(player.pause()).catch(() => { /* The isolated adapter retries. */ });
        const reply = op === 'state' ? { id, accepted: true, position: position / 1000, duration: duration / 1000 } : { id, accepted: true };
        window.dispatchEvent(new CustomEvent(PLAYER_RESPONSE, { detail: JSON.stringify(reply) }));
      } catch { /* A replaced or unavailable platform player is handled by the isolated adapter. */ }
    });
  },
});
