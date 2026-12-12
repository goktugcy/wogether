import type { Media, Readiness, SyncCapabilities } from '../protocol/generated';

export type PlayerEvent = 'play' | 'pause' | 'seek' | 'status' | 'ended';
export interface Sample {
  media?: Media;
  readiness: Readiness;
  paused: boolean;
  position: number;
  duration: number;
  rate: number;
  canAdjustRate: boolean;
  capabilities?: SyncCapabilities;
  bufferAhead?: number;
  readyState?: number;
  seeking?: boolean;
  waitingAt?: number;
  stalledAt?: number;
  frame?: { position: number; presentedAt: number; count: number };
  frames?: { total: number; dropped: number };
  ended?: boolean;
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
  restoreRate?(): void;
  observeFrames?(enabled: boolean): void;
  destroy(): void;
}

export abstract class NativeMediaAdapter implements MediaAdapter {
  protected video?: HTMLVideoElement;
  private listeners?: AbortController;
  private waiting = false;
  private waitingAt?: number;
  private stalledAt?: number;
  private frame?: Sample['frame'];
  private frameRequest?: number;
  private temporaryRate?: { original: number; applied: number };

  constructor(protected readonly onEvent: (event: PlayerEvent) => void) {}

  protected abstract findVideo(): HTMLVideoElement | undefined;
  protected abstract media(): Media | undefined;
  protected abstract ad(): boolean;
  protected live(): boolean { return false; }
  protected get canAdjustRate(): boolean { return true; }
  protected get nativeTimeline(): boolean { return true; }
  protected get detectsAds(): boolean { return true; }

  refresh() {
    const next = this.findVideo();
    if (this.video === next) return;
    this.observeFrames(false);
    this.restoreRate();
    this.listeners?.abort();
    this.waiting = false;
    this.waitingAt = undefined;
    this.stalledAt = undefined;
    this.video = next;
    if (next) {
      this.listeners = new AbortController();
      const listen = (name: string, handler: () => void) => next.addEventListener(name, handler, { signal: this.listeners!.signal });
      listen('play', () => this.onEvent('play'));
      listen('pause', () => this.onEvent('pause'));
      listen('seeking', () => { this.frame = undefined; });
      listen('seeked', () => this.onEvent('seek'));
      listen('ended', () => this.onEvent('ended'));
      for (const name of ['waiting', 'stalled']) listen(name, () => {
        if (name === 'waiting') this.waitingAt = performance.now();
        else this.stalledAt = performance.now();
        if (!next.paused && !next.seeking && next.readyState < HTMLMediaElement.HAVE_FUTURE_DATA) {
          this.waiting = true;
          this.onEvent('status');
        }
      });
      for (const name of ['canplay', 'playing', 'loadedmetadata', 'emptied', 'error']) listen(name, () => {
        this.waiting = false;
        if (name === 'emptied' || name === 'loadedmetadata') this.frame = undefined;
        this.onEvent('status');
      });
    }
    this.onEvent('status');
  }

  sample(): Sample {
    const video = this.video;
    const media = this.media();
    const ad = this.ad();
    const live = this.live();
    let readiness: Readiness = 'initializing';
    if (ad) readiness = 'advertisement';
    else if (video?.error || live) readiness = 'playback_error';
    else if (video?.seeking && media) readiness = 'seeking';
    else if (video && media && video.readyState >= HTMLMediaElement.HAVE_METADATA && !video.seeking) {
      readiness = this.waiting && video.readyState < HTMLMediaElement.HAVE_FUTURE_DATA ? 'buffering'
        : video.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA ? 'ready' : 'initializing';
    }
    const timeline = !!video && this.nativeTimeline && !live;
    const validPosition = !!video && !!media && !live && Number.isFinite(video.duration) && video.duration > 0;
    let bufferAhead: number | undefined;
    if (video && timeline && !ad && !video.seeking && video.readyState >= HTMLMediaElement.HAVE_METADATA) {
      const ranges = video.buffered;
      if (ranges.length) {
        bufferAhead = 0;
        for (let i = 0; i < ranges.length; i++) {
          if (ranges.start(i) <= video.currentTime + 0.03 && ranges.end(i) >= video.currentTime) {
            bufferAhead = ranges.end(i) - video.currentTime;
            break;
          }
        }
      }
    }
    const quality = !ad && video?.getVideoPlaybackQuality?.();
    return {
      media, readiness, paused: video?.paused ?? true, position: video?.currentTime ?? 0,
      duration: Number.isFinite(video?.duration) ? video!.duration : 0,
      rate: video?.playbackRate ?? 1, canAdjustRate: this.canAdjustRate,
      capabilities: {
        precise_position_read: validPosition,
        precise_seek: validPosition,
        playback_rate_control: !!video && this.canAdjustRate,
        buffer_metrics: timeline && typeof video?.buffered?.length === 'number',
        frame_metrics: timeline && typeof video?.requestVideoFrameCallback === 'function',
        scheduled_playback: !!video && !live,
        playback_state_observation: !!video,
        advertisement_detection: this.detectsAds,
        remote_control_only: false,
      },
      bufferAhead, readyState: video?.readyState, seeking: video?.seeking, ended: video?.ended,
      waitingAt: this.waitingAt, stalledAt: this.stalledAt,
      frame: timeline && !ad ? this.frame : undefined,
      frames: quality ? { total: quality.totalVideoFrames, dropped: quality.droppedVideoFrames } : undefined,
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
    const video = this.video;
    if (!video || this.ad() || !this.canAdjustRate) return;
    if (!this.temporaryRate || Math.abs(video.playbackRate - this.temporaryRate.applied) >= 0.02) {
      this.temporaryRate = { original: video.playbackRate, applied: value };
    }
    video.playbackRate = value;
    this.temporaryRate.applied = value;
  }

  restoreRate() {
    const rate = this.temporaryRate;
    this.temporaryRate = undefined;
    if (this.video && rate && Math.abs(this.video.playbackRate - rate.applied) < 0.02) {
      this.video.playbackRate = rate.original;
    }
  }

  observeFrames(enabled: boolean) {
    const video = this.video;
    if (!enabled) {
      if (this.frameRequest !== undefined) video?.cancelVideoFrameCallback?.(this.frameRequest);
      this.frameRequest = undefined;
      this.frame = undefined;
    } else if (video && this.nativeTimeline && this.frameRequest === undefined
        && typeof video.requestVideoFrameCallback === 'function') {
      this.frameRequest = video.requestVideoFrameCallback((_now, metadata) => {
        if (this.video !== video) return;
        this.frameRequest = undefined;
        if (!video.seeking) {
          this.frame = { position: metadata.mediaTime, presentedAt: metadata.presentationTime, count: metadata.presentedFrames };
        }
      });
    }
  }

  destroy() {
    this.observeFrames(false);
    this.restoreRate();
    this.listeners?.abort();
    this.video = undefined;
  }
}
