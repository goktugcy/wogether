import { NETFLIX_REQUEST, NETFLIX_RESPONSE } from '../adapters/netflix-bridge';

interface Player {
  getDuration?(): number;
  isPaused?(): boolean;
  play?(): void;
  pause?(): void;
  seek?(milliseconds: number): void;
}
interface Manager {
  getAllPlayerSessionIds?(): string[];
  getVideoPlayerBySessionId?(id: string): Player | undefined;
}
interface NetflixHost {
  netflix?: { appContext?: { state?: { playerApp?: { getAPI?(): { videoPlayer?: Manager } } } } };
}

function activePlayer(): Player | undefined {
  const host = window as unknown as NetflixHost;
  const manager = host.netflix?.appContext?.state?.playerApp?.getAPI?.()?.videoPlayer;
  const ids = manager?.getAllPlayerSessionIds?.() ?? [];
  const id = ids.find(value => typeof value === 'string' && /watch/i.test(value)) ?? (ids.length === 1 ? ids[0] : undefined);
  if (!id) return;
  const player = manager?.getVideoPlayerBySessionId?.(id);
  if (player && typeof player.play === 'function' && typeof player.pause === 'function' && typeof player.seek === 'function') {
    const duration = player.getDuration?.();
    if (typeof duration === 'number' && Number.isFinite(duration) && duration > 0) return player;
  }
}

export default defineContentScript({
  matches: ['https://www.netflix.com/*'],
  world: 'MAIN',
  runAt: 'document_start',
  main() {
    window.addEventListener(NETFLIX_REQUEST, (event: Event) => {
      if (!(event instanceof CustomEvent) || typeof event.detail !== 'string' || event.detail.length > 250
          || !/^\/watch\/\d{6,12}\/?$/.test(location.pathname)) return;
      try {
        const { id, op, seconds } = JSON.parse(event.detail);
        if (typeof id !== 'string' || !/^[\w-]{1,64}$/.test(id)
            || !['probe', 'play', 'pause', 'seek'].includes(op)) return;
        const player = activePlayer();
        let accepted = !!player;
        if (player && op === 'play') player.play?.();
        if (player && op === 'pause') player.pause?.();
        if (player && op === 'seek') {
          accepted = typeof seconds === 'number' && Number.isFinite(seconds) && seconds >= 0 && seconds <= 86_400;
          if (accepted) player.seek?.(Math.min(seconds * 1000, player.getDuration!() - 50));
        }
        window.dispatchEvent(new CustomEvent(NETFLIX_RESPONSE, { detail: JSON.stringify({ id, accepted }) }));
      } catch { /* A replaced or unavailable platform player is handled by the isolated adapter. */ }
    });
  },
});
