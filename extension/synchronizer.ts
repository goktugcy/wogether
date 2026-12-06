import type { ErrorCode, Media, Readiness, RoomState } from './protocol/generated';
import type { MediaAdapter, PlayerEvent, Sample } from './adapters/media';
import type { Control } from './entrypoints/background';
import type { MessageKey } from './i18n';
import { mediaUrl, sameMedia } from './network';

export function positionAt(playback: RoomState['playback'], now: number): number {
  if (playback.phase !== 'playing' && playback.phase !== 'scheduled') return playback.position_ms / 1000;
  return (playback.position_ms + Math.max(0, now - playback.at_ms)) / 1000;
}

type Effect = 'play' | 'pause' | 'seek';

export class OperationGate {
  private pending: { effect: Effect; until: number; position?: number }[] = [];

  // Platform seeks, especially Netflix's, can land seconds later, out of order, and slightly away from the target.
  expect(effect: Effect, now: number, position?: number) {
    this.pending = this.pending.filter(request => request.until >= now);
    this.pending.push({ effect, until: now + (effect === 'seek' ? 8000 : 900), position });
  }

  consume(effect: Effect, now: number, position: number): boolean {
    const index = this.pending.findIndex(request => request.effect === effect && request.until >= now
      && (request.position === undefined || Math.abs(position - request.position) <= 1.5));
    if (index < 0) return false;
    this.pending.splice(index, 1);
    return true;
  }

  clear() { this.pending = []; }
}

export class Synchronizer {
  private room?: RoomState;
  private participant?: string;
  private connected = false;
  private offset?: number;
  private timer?: ReturnType<typeof setInterval>;
  private scheduled?: ReturnType<typeof setTimeout>;
  private nextSeek = 0;
  private lastDrift = 0;
  private appliedRevision = -1;
  private reported?: Readiness;
  private reportedMedia?: Media;
  private transitioning?: string;
  private autoplayBlocked = false;
  private rate?: number;
  private originalRate?: number;
  private operation = new OperationGate();
  private requestedSeek?: { id: string; position: number; until: number; retried: boolean; retry?: boolean };

  constructor(
    private adapter: MediaAdapter,
    private send: (command: Control, id?: string) => void,
    private feedback: (message: MessageKey) => void,
    private navigate: (url: string) => void = url => location.assign(url),
  ) {}

  connection(connected: boolean) {
    this.connected = connected;
    if (!connected) {
      this.offset = undefined;
      this.cancelScheduled();
      if (this.room?.settings.strict) this.pause(this.adapter.sample());
      this.restoreRate();
    }
  }

  clock(offset: number) {
    this.offset = offset;
    this.schedule();
  }

  welcome(room: RoomState, participant: string, resumed = false) {
    this.participant = participant;
    this.room = undefined;
    this.reported = undefined;
    this.appliedRevision = -1;
    this.transitioning = undefined;
    this.nextSeek = 0;
    this.operation.clear();
    this.requestedSeek = undefined;
    const local = this.adapter.sample().media;
    const hostNavigated = resumed && room.host_id === participant && local?.platform === room.media.platform;
    this.state(room, !hostNavigated);
    this.timer ??= setInterval(() => this.reconcile(), 350);
  }

  state(room: RoomState, initial = false) {
    const previous = this.room;
    if (previous && (previous.id !== room.id || previous.serial > room.serial)) return;
    const local = room.participants.find(member => member.id === this.participant);
    if (previous?.playback.revision !== room.playback.revision && local?.readiness === 'seeking') {
      this.reported = undefined;
      this.nextSeek = 0;
    }
    this.room = room;
    if (this.requestedSeek?.id === room.playback.operation
        || (previous && !sameMedia(previous.media, room.media))) this.requestedSeek = undefined;
    else if (this.requestedSeek?.retry) this.requestSeek(this.requestedSeek.position, room.playback.revision, true);
    if (initial || (previous && !sameMedia(previous.media, room.media))) {
      this.reported = undefined;
      this.transitioning = undefined;
      this.autoplayBlocked = false;
      this.appliedRevision = -1;
      if (!sameMedia(this.adapter.sample().media, room.media)) {
        this.navigate(mediaUrl(room.media));
        return;
      }
    }
    this.reconcile();
  }

  local(event: PlayerEvent) {
    if (!this.room) return;
    const sample = this.adapter.sample();
    if (event === 'status') { this.reconcile(); return; }
    if (event !== 'ended' && this.operation.consume(event, performance.now(), sample.position)) return;
    if (!this.connected || !sameMedia(sample.media, this.room.media) || sample.readiness === 'advertisement') return;
    if (this.room.settings.host_only && this.participant !== this.room.host_id) {
      this.reconcile();
      return;
    }
    const revision = this.room.playback.revision;
    if (event === 'seek' && sample.duration > 0) {
      // A late platform seek that lands where the room already is would only restart everyone's alignment.
      const expected = this.requestedSeek?.position ?? positionAt(this.room.playback, Date.now() + (this.offset ?? 0));
      if (Math.abs(sample.position - expected) >= 1) this.requestSeek(sample.position, revision);
    } else if (event === 'play') {
      this.autoplayBlocked = false;
      this.send({ type: 'play', revision });
      this.pause(sample);
    } else if (event === 'ended' || (event === 'pause' && sample.readiness === 'ready')) {
      this.send({ type: 'pause', revision });
    }
  }

  /** Returns true when the synchronizer retries the rejected command itself. */
  rejected(id: string | null, code: ErrorCode): boolean {
    if (code === 'stale') this.transitioning = undefined;
    const request = this.requestedSeek;
    if (!request || request.id !== id) return false;
    if (code === 'stale' && !request.retried) {
      request.retry = true;
      return true;
    }
    this.requestedSeek = undefined;
    this.reconcile();
    return false;
  }

  retry() {
    if (!this.room || !this.connected) return;
    this.autoplayBlocked = false;
    this.reconcile();
  }

  reconcile() {
    this.adapter.refresh();
    const sample = this.adapter.sample();
    const room = this.room;
    if (!room || !this.connected) return;
    if (!sameMedia(sample.media, room.media)) {
      if (sample.media && this.participant === room.host_id && sample.media.platform === room.media.platform
          && sample.media.id !== this.transitioning && sample.readiness === 'ready') {
        this.transitioning = sample.media.id;
        this.send({ type: 'media', revision: room.playback.revision, media: sample.media });
        return;
      }
      if (!this.transitioning && this.reported !== 'transition') this.report('transition', room.media);
      if (sample.media && this.participant !== room.host_id && sample.readiness === 'ready') {
        this.feedback('returningToHostVideo');
        this.navigate(mediaUrl(room.media));
      }
      return;
    }

    if (sample.readiness !== 'ready') this.report(sample.readiness, room.media);
    if (sample.readiness === 'advertisement' || sample.readiness === 'playback_error') {
      this.cancelScheduled();
      return;
    }
    const moving = room.playback.phase === 'playing' || room.playback.phase === 'scheduled';
    if (moving && this.offset === undefined) {
      // Without the server clock, the last playback timestamp would rewind a participant who just joined.
      this.pause(sample);
      return;
    }
    const clock = Date.now() + (this.offset ?? 0);
    const now = performance.now();
    const start = moving && this.offset !== undefined && clock + 12 >= room.playback.at_ms;
    const waitingOnSample = sample.readiness !== 'ready';
    if (!start || waitingOnSample) {
      this.pause(sample);
      this.restoreRate();
    }
    if (waitingOnSample) return;
    if (this.requestedSeek) {
      // Keep the local seek until the room accepts or rejects it.
      if (now < this.requestedSeek.until) return;
      this.requestedSeek = undefined;
    }

    const target = Math.min(positionAt(room.playback, start ? clock : room.playback.at_ms), Math.max(0, sample.duration - 0.05));
    const drift = target - sample.position;
    const changed = this.appliedRevision !== room.playback.revision;
    const aligning = this.reported !== 'ready';
    const needsSeek = Math.abs(drift) >= (changed || aligning || !moving ? 0.2 : sample.canAdjustRate ? 0.75 : 0.4);
    if (!needsSeek) this.report('ready', room.media);
    if (needsSeek && now >= this.nextSeek) {
      this.operation.expect('seek', now, target);
      this.nextSeek = now + 1750;
      try {
        this.adapter.seek(target);
      } catch {
        this.report('playback_error', room.media);
        this.feedback('playerPositionFailed');
      }
      this.restoreRate();
      if (aligning) return;
    } else if (start && !sample.paused && sample.canAdjustRate) {
      if (Math.abs(drift) > 0.075) {
        this.originalRate ??= sample.rate;
        const next = Math.max(0.96, Math.min(1.04, 1 + drift * 0.20));
        if (Math.abs(next - sample.rate) > 0.007) {
          this.rate = next;
          this.adapter.rate(next);
        }
      } else if (Math.abs(drift) < 0.04) {
        this.restoreRate();
      }
    }
    this.appliedRevision = room.playback.revision;
    if (aligning && needsSeek) return;
    if (start && sample.paused && !this.autoplayBlocked) {
      this.operation.expect('play', now);
      void this.adapter.play().catch(() => {
        this.autoplayBlocked = true;
        this.feedback('playbackBlocked');
        this.report('playback_error', room.media);
      });
    } else if (moving && !start) {
      this.schedule();
    }
    if (start && now - this.lastDrift > 15_000) {
      this.lastDrift = now;
      this.send({ type: 'drift', milliseconds: Math.round(Math.max(-30_000, Math.min(30_000, drift * 1000))) });
    }
  }

  clear() {
    this.room = undefined;
    this.connected = false;
    this.cancelScheduled();
    clearInterval(this.timer);
    this.timer = undefined;
    this.restoreRate();
  }

  private schedule() {
    this.cancelScheduled();
    if (!this.connected || this.offset === undefined || this.room?.playback.phase !== 'scheduled') return;
    const delay = this.room.playback.at_ms - (Date.now() + this.offset);
    if (delay > 12 && delay < 1000) this.scheduled = setTimeout(() => this.reconcile(), delay);
  }

  private requestSeek(position: number, revision: number, retried = false) {
    const id = crypto.randomUUID();
    this.requestedSeek = { id, position, until: performance.now() + 6000, retried };
    this.send({ type: 'seek', revision, position_ms: Math.round(position * 1000) }, id);
  }

  private report(readiness: Readiness, media: Media) {
    if (this.autoplayBlocked && readiness === 'ready') readiness = 'playback_error';
    if (readiness === this.reported && sameMedia(this.reportedMedia, media)) return;
    this.reported = readiness;
    this.reportedMedia = media;
    this.send({ type: 'ready', readiness, media });
  }

  private cancelScheduled() { clearTimeout(this.scheduled); }

  private pause(sample: Sample) {
    if (!sample.paused && sample.readiness !== 'advertisement') {
      this.operation.expect('pause', performance.now());
      this.adapter.pause();
    }
  }

  private restoreRate() {
    if (this.rate === undefined || this.originalRate === undefined) return;
    if (Math.abs(this.adapter.sample().rate - this.rate) < 0.02) this.adapter.rate(this.originalRate);
    this.rate = undefined;
    this.originalRate = undefined;
  }
}
