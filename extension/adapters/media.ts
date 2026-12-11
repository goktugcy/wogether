import type { Media, Readiness } from '../protocol/generated';

export type PlayerEvent = 'play' | 'pause' | 'seek' | 'status' | 'ended';
export interface Sample {
  media?: Media;
  readiness: Readiness;
  paused: boolean;
  position: number;
  duration: number;
  rate: number;
  canAdjustRate: boolean;
}

export interface WatchControl {
  target: HTMLElement;
  placement: 'append' | 'after' | 'before';
  variant?: 'player-watch' | 'disney' | 'youtube' | 'youtube-card' | 'youtube-watch';
  iconSizeFrom?: HTMLElement;
  playSizeFrom?: HTMLElement;
  heightFrom?: HTMLElement;
  media?: () => Media | undefined;
  nativePlay?: HTMLButtonElement;
}

export interface MediaAdapter {
  refresh(): void;
  sample(): Sample;
  pause(): void;
  play(): Promise<void>;
  seek(seconds: number): void;
  rate(value: number): void;
  destroy(): void;
}

export abstract class NativeMediaAdapter implements MediaAdapter {
  protected video?: HTMLVideoElement;
  private listeners?: AbortController;
  private waiting = false;

  constructor(protected readonly onEvent: (event: PlayerEvent) => void) {}

  protected abstract findVideo(): HTMLVideoElement | undefined;
  protected abstract media(): Media | undefined;
  protected abstract ad(): boolean;
  protected live(): boolean { return false; }
  protected get canAdjustRate(): boolean { return true; }

  refresh() {
    const next = this.findVideo();
    if (this.video === next) return;
    this.listeners?.abort();
    this.waiting = false;
    this.video = next;
    if (next) {
      this.listeners = new AbortController();
      const listen = (name: string, handler: () => void) => next.addEventListener(name, handler, { signal: this.listeners!.signal });
      listen('play', () => this.onEvent('play'));
      listen('pause', () => this.onEvent('pause'));
      listen('seeked', () => this.onEvent('seek'));
      listen('ended', () => this.onEvent('ended'));
      for (const name of ['waiting', 'stalled']) listen(name, () => {
        if (!next.paused && !next.seeking && next.readyState < HTMLMediaElement.HAVE_FUTURE_DATA) {
          this.waiting = true;
          this.onEvent('status');
        }
      });
      for (const name of ['canplay', 'playing', 'loadedmetadata', 'emptied', 'error']) listen(name, () => {
        this.waiting = false;
        this.onEvent('status');
      });
    }
    this.onEvent('status');
  }

  sample(): Sample {
    const video = this.video;
    const media = this.media();
    let readiness: Readiness = 'initializing';
    if (this.ad()) readiness = 'advertisement';
    else if (video?.error || this.live()) readiness = 'playback_error';
    else if (video && media && video.readyState >= HTMLMediaElement.HAVE_METADATA && !video.seeking) {
      readiness = this.waiting && video.readyState < HTMLMediaElement.HAVE_FUTURE_DATA ? 'buffering'
        : video.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA ? 'ready' : 'initializing';
    }
    return {
      media, readiness, paused: video?.paused ?? true, position: video?.currentTime ?? 0,
      duration: Number.isFinite(video?.duration) ? video!.duration : 0,
      rate: video?.playbackRate ?? 1, canAdjustRate: this.canAdjustRate,
    };
  }

  async play() {
    if (!this.video || this.ad()) return;
    await this.video.play();
  }

  pause() {
    if (!this.ad()) this.video?.pause();
  }

  seek(seconds: number) {
    const video = this.video;
    if (!video || this.ad() || this.live() || !Number.isFinite(video.duration)) return;
    const maximum = Math.max(0, video.duration - 0.05);
    const target = Math.max(0, Math.min(maximum, seconds));
    if (video.seekable.length && !Array.from({ length: video.seekable.length }, (_, i) => i)
      .some(i => target >= video.seekable.start(i) && target <= video.seekable.end(i))) return;
    video.currentTime = target;
  }

  rate(value: number) {
    if (this.video && !this.ad() && this.canAdjustRate) this.video.playbackRate = value;
  }

  destroy() {
    this.listeners?.abort();
    this.video = undefined;
  }
}
