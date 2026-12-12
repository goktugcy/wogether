import { mediaFromUrl } from '../network';
import { NativeMediaAdapter, type Sample, type WatchControl } from './media';
import { playerRequest } from './player-bridge';

function videos(root: Document | ShadowRoot, found: HTMLVideoElement[] = []) {
  for (const element of root.querySelectorAll('*')) {
    if (element instanceof HTMLVideoElement) found.push(element);
    if (element.shadowRoot) videos(element.shadowRoot, found);
  }
  return found;
}

function seconds(value: unknown) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
}

// Disney+ plays through Media Source Extensions: the video element's clock restarts at every seek and has no length.
// Position, length, and seeking come from the page's own player through the main-world bridge.
export class DisneyAdapter extends NativeMediaAdapter {
  private clock?: { id: string; position: number; at: number; rate: number; paused: boolean };

  protected findVideo() {
    if (!this.media()) return;
    let largest: HTMLVideoElement | undefined;
    let area = 0;
    // An idle placeholder video sits beside the one that plays the title.
    for (const video of videos(document)) {
      const { width, height } = video.getBoundingClientRect();
      if (video.readyState > HTMLMediaElement.HAVE_NOTHING && width * height > area) {
        largest = video;
        area = width * height;
      }
    }
    return largest;
  }

  protected media() { return mediaFromUrl(location.href); }
  protected ad() { return false; }
  protected override get nativeTimeline() { return false; }
  protected override get detectsAds() { return false; }

  override sample(): Sample {
    const sample = super.sample();
    const state = sample.media && this.video ? playerRequest('state') : undefined;
    const position = seconds(state?.position);
    const duration = seconds(state?.duration);
    if (!sample.media || position === undefined || !duration) {
      this.clock = undefined;
      return { ...sample, readiness: sample.readiness === 'ready' ? 'initializing' : sample.readiness, position: 0, duration: 0 };
    }
    const now = performance.now();
    const previous = this.clock?.id === sample.media.id ? this.clock : undefined;
    this.clock = { id: sample.media.id, position, at: now, rate: sample.rate, paused: sample.paused };
    // A title reports 0 while it loads and then moves to the account's resume point on its own.
    const capabilities = { ...sample.capabilities!, precise_position_read: true, precise_seek: true };
    if (!previous?.position) return { ...sample, capabilities, position, duration };
    const elapsed = (now - previous.at) / 1000;
    const expected = previous.position + (previous.paused ? 0 : elapsed * previous.rate);
    if (elapsed <= 3 && Math.abs(position - expected) > 1.5) {
      // Reported before returning, so the synchronizer records the seek before it compares this position with the room.
      this.onEvent('seek');
    }
    return { ...sample, capabilities, position, duration };
  }

  override async play() {
    if (!playerRequest('play')) await super.play();
  }

  override pause() {
    if (!playerRequest('pause')) super.pause();
  }

  override seek(seconds: number) {
    if (!playerRequest('seek', seconds)) throw new Error('The Disney+ player is unavailable.');
  }
}

const ACTIONS = '[data-testid="details-featured-actions"]';
const PLAY = 'a[data-testid="playback-action-button"]';

export function disneyControls(): WatchControl[] {
  if (mediaFromUrl(location.href)?.platform === 'disney') {
    const fullscreen = document.fullscreenElement;
    const target = fullscreen instanceof HTMLElement && !(fullscreen instanceof HTMLVideoElement) ? fullscreen : document.body;
    return [{ target, placement: 'append', variant: 'player-watch', media: () => mediaFromUrl(location.href) }];
  }
  const controls: WatchControl[] = [];
  for (const row of document.querySelectorAll<HTMLElement>(ACTIONS)) {
    const play = row.querySelector<HTMLAnchorElement>(PLAY);
    if (!play?.getClientRects().length || mediaFromUrl(play.href)?.platform !== 'disney') continue;
    // Other extensions add their own actions to this row, so Wogether follows the last Disney+ action.
    const target = [...row.children].findLast(item => item.matches('[data-testid]') || item.querySelector('[data-testid]'));
    if (target instanceof HTMLElement) {
      controls.push({ target, placement: 'after', variant: 'disney', playSizeFrom: play, media: () => mediaFromUrl(play.href) });
    }
  }
  return controls;
}
