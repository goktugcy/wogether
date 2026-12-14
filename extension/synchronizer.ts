import type { ErrorCode, Media, Readiness, RoomState, SyncMode, SyncTiming } from './protocol/generated';
import type { MediaAdapter, PlayerEvent, Sample } from './adapters/media';
import type { Control } from './entrypoints/background';
import type { MessageKey } from './i18n';
import { mediaUrl, sameMedia } from './network';
import {
  BufferHealthModel, CLOCK_TTL_MS, DriftController, SYNC_ENGINE, connectionQuality, median, monotonicTime, recoveryState,
  type BufferHealth, type ClockEstimate, type ConnectionQuality, type Correction, type RecoveryState,
} from './sync-engine';

export function positionAt(playback: RoomState['playback'], now: number): number {
  if (playback.phase !== 'playing' && playback.phase !== 'scheduled') return playback.position_ms / 1000;
  return (playback.position_ms + Math.max(0, now - playback.at_ms)) / 1000;
}

type Effect = 'play' | 'pause' | 'seek';

export class OperationGate {
  private pending: { effect: Effect; until: number; position?: number }[] = [];

  // Platform seeks, especially Netflix's, can land seconds later, out of order, and slightly away from the target.
  expect(effect: Effect, now: number, position?: number) {
    this.pending = this.pending.filter(request => request.until >= now).slice(-15);
    this.pending.push({ effect, until: now + (effect === 'seek' ? 8000 : effect === 'play' ? 2000 : 900), position });
  }

  consume(effect: Effect, now: number, position: number): boolean {
    const index = this.pending.findIndex(request => request.effect === effect && request.until >= now
      && (request.position === undefined || Math.abs(position - request.position) <= 1.5));
    if (index < 0) return false;
    this.pending.splice(index, 1);
    return true;
  }

  inFlight(effect: Effect, now: number) {
    return this.pending.some(request => request.effect === effect && request.until >= now);
  }

  clear() { this.pending = []; }
}

export interface SyncStatus {
  state: RecoveryState;
  health: BufferHealth;
  clock?: ClockEstimate;
  quality: ConnectionQuality;
  drift?: number;
  startDelay?: number;
  correction: Correction;
  capabilities?: Sample['capabilities'];
  engine: number;
}

export class Synchronizer {
  private room?: RoomState;
  private participant?: string;
  private connected = false;
  private estimate?: ClockEstimate;
  private timer?: ReturnType<typeof setTimeout>;
  private scheduled?: ReturnType<typeof setTimeout>;
  private readonly drift = new DriftController();
  private readonly buffer = new BufferHealthModel();
  private health: BufferHealth = { state: 'unknown', confidence: 0 };
  private profile?: string;
  private signal?: { at: number; risk: boolean; revision: number };
  private commandTimes: number[] = [];
  private playAttempt?: { revision: number; at: number; position: number; frameCount: number; eligible: boolean };
  private attempts = 0;
  private acknowledged = -1;
  private observedStart = false;
  private startDelay?: number;
  private lastProgress?: { position: number; at: number };
  private recoveringSince?: number;
  private lastSample?: { at: number; wall: number };
  private reconciling = false;
  private freshSnapshot = false;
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
    private status: (status: SyncStatus) => void = () => {},
    private refreshClock: () => void = () => {},
  ) {}

  connection(connected: boolean) {
    if (connected === this.connected) return;
    this.connected = connected;
    if (!connected) {
      this.estimate = undefined;
      this.freshSnapshot = false;
      this.lastSample = undefined;
      this.buffer.reset();
      this.recoveringSince = undefined;
      this.cancelScheduled();
      clearTimeout(this.timer);
      this.timer = undefined;
      this.playAttempt = undefined;
      this.lastProgress = undefined;
      this.startDelay = undefined;
      this.adapter.observeFrames?.(false);
      if (this.room && this.mode(this.room) === 'strict') this.pause(this.adapter.sample());
      this.restoreRate();
      this.publish('reconnecting');
    }
  }

  clock(estimate: ClockEstimate | number) {
    this.estimate = typeof estimate === 'number'
      ? { offset: estimate, latency: 0, jitter: 0, uncertainty: 0, measuredAt: monotonicTime(), skew: 0 }
      : estimate;
    this.reconcile();
  }

  invalidateClock() {
    this.estimate = undefined;
    this.freshSnapshot = false;
    this.playAttempt = undefined;
    this.observedStart = false;
    this.lastProgress = undefined;
    this.lastSample = undefined;
    this.buffer.reset();
    this.restoreRate();
    this.cancelScheduled();
  }

  wake() {
    this.invalidateClock();
    if (this.connected && this.room) this.refreshClock();
    this.reconcile();
  }

  welcome(room: RoomState, participant: string, resumed = false) {
    this.participant = participant;
    this.room = undefined;
    this.reported = undefined;
    this.appliedRevision = -1;
    this.transitioning = undefined;
    this.profile = undefined;
    this.signal = undefined;
    this.acknowledged = -1;
    this.autoplayBlocked = false;
    this.resetPlayback(true);
    this.operation.clear();
    this.requestedSeek = undefined;
    const local = this.adapter.sample().media;
    const hostNavigated = resumed && room.host_id === participant && local?.platform === room.media.platform;
    this.state(room, !hostNavigated);
  }

  state(room: RoomState, initial = false) {
    const previous = this.room;
    if (previous && (previous.id !== room.id || previous.serial > room.serial
      || previous.playback.revision > room.playback.revision)) return;
    const local = room.participants.find(member => member.id === this.participant);
    if (previous?.playback.revision !== room.playback.revision) {
      this.resetPlayback(local?.readiness === 'seeking' || previous?.playback.operation !== room.playback.operation);
      if (local?.readiness === 'seeking') this.reported = undefined;
    }
    this.room = room;
    this.freshSnapshot = true;
    if (this.requestedSeek?.id === room.playback.operation
        || (previous && !sameMedia(previous.media, room.media))) this.requestedSeek = undefined;
    else if (this.requestedSeek?.retry) this.requestSeek(this.requestedSeek.position, room.playback.revision, true);
    if (initial || (previous && !sameMedia(previous.media, room.media))) {
      this.reported = undefined;
      this.transitioning = undefined;
      this.autoplayBlocked = false;
      this.appliedRevision = -1;
      this.commandTimes = [];
      this.buffer.reset();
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
    if (event !== 'ended' && this.operation.consume(event, performance.now(), sample.position)) {
      if (event === 'play' && (this.room.playback.intent === 'pause'
          || this.room.playback.phase === 'blocked' || this.room.break_plan?.active
          || (!this.connected && this.mode(this.room) === 'strict'))) this.pause(sample);
      return;
    }
    if (!this.connected || !sameMedia(sample.media, this.room.media) || sample.readiness === 'advertisement') return;
    if (this.room.settings.host_only && this.participant !== this.room.host_id) {
      this.reconcile();
      return;
    }
    const revision = this.room.playback.revision;
    if (event === 'seek' && sample.duration > 0) {
      // A late platform seek that lands where the room already is would only restart everyone's alignment.
      const expected = this.requestedSeek?.position ?? positionAt(this.room.playback, this.serverNow() ?? this.room.playback.at_ms);
      if (Math.abs(sample.position - expected) >= 1) this.requestSeek(sample.position, revision);
    } else if (event === 'play') {
      this.autoplayBlocked = false;
      this.send({ type: 'play', revision });
      this.pause(sample);
    } else if (event === 'ended' || (event === 'pause' && sample.readiness === 'ready' && !sample.ended)) {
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
    this.attempts = 0;
    this.reconcile();
  }

  reconcile() {
    if (this.reconciling || !this.room || !this.connected) return;
    clearTimeout(this.timer);
    this.reconciling = true;
    try {
      this.step();
    } finally {
      this.reconciling = false;
      if (this.room && this.connected) {
        const phase = this.room.playback.phase;
        const active = phase === 'playing' || phase === 'scheduled' || phase === 'blocked';
        const urgent = this.health.state === 'at_risk' || this.health.state === 'critical'
          || this.health.state === 'buffering' || this.health.state === 'recovering' || !!this.playAttempt;
        const delay = this.hidden() ? 1650 : urgent ? 250 : active ? 400 : 900;
        this.timer = setTimeout(() => this.reconcile(), delay);
      }
    }
  }

  private step() {
    const room = this.room;
    if (!room) return;
    if (!this.freshSnapshot) {
      this.publish('degraded');
      return;
    }
    const now = performance.now();
    const wall = Date.now();
    if (this.lastSample && (now - this.lastSample.at > 7500
        || Math.abs((wall - this.lastSample.wall) - (now - this.lastSample.at)) > 2000)) {
      this.invalidateClock();
      this.refreshClock();
      return;
    }
    this.lastSample = { at: now, wall };
    this.adapter.refresh();
    const sample = this.adapter.sample();
    const mode = this.mode(room);
    const visible = !this.hidden();
    if (room.sync_engine === SYNC_ENGINE && sample.capabilities) {
      const profile = JSON.stringify(sample.capabilities);
      if (this.profile !== profile) {
        this.profile = profile;
        this.send({ type: 'sync_profile', engine: SYNC_ENGINE, capabilities: sample.capabilities });
      }
    }
    if (!sameMedia(sample.media, room.media)) {
      this.adapter.observeFrames?.(false);
      this.lastProgress = undefined;
      this.restoreRate();
      this.buffer.reset();
      this.publish('recovering', sample);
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

    const moving = room.playback.phase === 'playing' || room.playback.phase === 'scheduled';
    this.adapter.observeFrames?.(visible && moving && !sample.ended && (!sample.paused || !!this.playAttempt)
      && sample.readiness !== 'advertisement' && sample.readiness !== 'playback_error');
    if (visible && moving && !sample.paused && !sample.ended && sample.readiness === 'ready') {
      this.observeProgress(sample, now);
      const frame = sample.frame;
      // Frame callbacks can stall while the media clock keeps moving, for example when the player is obscured.
      if (frame && this.lastProgress && now - Math.max(frame.presentedAt, this.lastProgress.at) > 1700
          && sample.duration - sample.position > 0.2) sample.readiness = 'buffering';
    } else {
      this.lastProgress = undefined;
    }
    this.health = this.buffer.observe(sample, now, visible, room.recovery_pause);
    if (sample.readiness === 'buffering') this.recoveringSince ??= now;
    else if (sample.readiness === 'ready' && this.recoveringSince !== undefined) {
      const low = this.health.state === 'recovering' && this.health.ahead !== undefined && this.health.ahead < 1.5;
      if (low && now - this.recoveringSince < 3000) {
        this.publish('recovering', sample);
        return;
      }
      this.recoveringSince = undefined;
    }
    const clock = this.serverNow();
    const uncertainty = this.estimate?.uncertainty ?? 0;
    this.reportHealth(room, sample, now, clock);
    const ownSeek = sample.readiness === 'seeking' && this.operation.inFlight('seek', now);
    if (sample.readiness !== 'ready' && !ownSeek) this.report(sample.readiness, room.media);
    if (sample.readiness === 'advertisement' || sample.readiness === 'playback_error') {
      this.cancelScheduled();
      this.playAttempt = undefined;
      this.restoreRate();
      this.publish(sample.readiness === 'advertisement' ? 'recovering' : 'degraded', sample);
      return;
    }
    if (moving && clock === undefined) {
      if (this.appliedRevision < 0) this.pause(sample);
      this.publish('degraded', sample);
      return;
    }
    const lateBy = (clock ?? room.playback.at_ms) - room.playback.at_ms;
    const compensation = this.compensation(room, sample, visible);
    const start = moving && lateBy >= -compensation;
    const waitingOnSample = sample.readiness !== 'ready';
    if (!start || waitingOnSample) {
      if (!start || (mode === 'strict' && !ownSeek)) this.pause(sample);
      this.restoreRate();
    }
    if (waitingOnSample) {
      this.cancelScheduled();
      this.publish(sample.readiness === 'buffering' ? 'buffering' : 'recovering', sample);
      return;
    }
    if (this.requestedSeek) {
      // Keep the local seek until the room accepts or rejects it.
      if (now < this.requestedSeek.until) return;
      this.requestedSeek = undefined;
    }

    const target = Math.min(positionAt(room.playback, start ? clock! : room.playback.at_ms), Math.max(0, sample.duration - 0.05));
    const frame = sample.frame;
    const frameAge = frame ? now - frame.presentedAt : Infinity;
    const position = frame && !sample.paused && frameAge >= 0 && frameAge <= 120 && Math.abs(frame.position - sample.position) < 0.25
      ? frame.position + frameAge * sample.rate / 1000 : sample.position;
    const drift = target - position;
    this.observeStart(room, sample, now, clock);
    const changed = this.appliedRevision !== room.playback.revision;
    const aligning = this.reported !== 'ready';
    const precise = sample.capabilities?.precise_position_read ?? sample.duration > 0;
    const readyTarget = Math.abs(drift) < 0.22 + Math.min(0.6, uncertainty / 1000);
    const atRisk = ['at_risk', 'critical', 'recovering'].includes(this.health.state);
    const canRate = precise && sample.canAdjustRate && !sample.paused && start && uncertainty <= 350;
    const correction = this.drift.decide({
      drift, now, uncertainty, aligning: changed || aligning, moving, visible,
      canRate, atRisk, correcting: this.rate !== undefined,
    });
    const seek = correction === 'seek' && precise && sample.capabilities?.precise_seek !== false;
    if (!aligning || readyTarget || !precise || (moving && (!visible || uncertainty > 600))) this.report('ready', room.media);
    if (seek) {
      this.operation.expect('seek', now, target);
      try {
        this.adapter.seek(target);
      } catch {
        this.report('playback_error', room.media);
        this.feedback('playerPositionFailed');
      }
      this.restoreRate();
      this.publish('realigning', sample, drift, 'seek');
      this.appliedRevision = room.playback.revision;
      return;
    }
    if (this.rate !== undefined && (Math.abs(sample.rate - this.rate) >= 0.02
        || (this.originalRate !== undefined && drift * (this.rate - this.originalRate) < 0)
        || !canRate || !visible || uncertainty > 350 || Math.abs(drift) < 0.075 || (atRisk && drift > 0))) {
      this.restoreRate();
    }
    if (correction === 'rate') {
      this.originalRate ??= sample.rate;
      const next = this.originalRate * (1 + Math.max(-0.04, Math.min(0.04, drift * 0.10)));
      if (Math.abs(next - sample.rate) > 0.006) {
        this.rate = next;
        this.adapter.rate(next);
      }
    }
    this.appliedRevision = room.playback.revision;
    if (start && sample.paused && !sample.ended && !this.autoplayBlocked
        && (!aligning || readyTarget || !precise || !visible || uncertainty > 600)) {
      this.play(room, sample, now, lateBy >= -2_000 && lateBy <= 1_500);
    } else if (moving && !start) {
      this.schedule();
    }
    const verifiedDrift = start && !sample.paused && this.observedStart && visible && precise && !sample.ended ? drift : undefined;
    this.publish(recoveryState(room.playback, mode, this.health, clock !== undefined, verifiedDrift, uncertainty,
      this.rate !== undefined, !!room.recovery_pause), sample, precise ? drift : undefined, this.rate ? 'rate' : 'observe');
  }

  clear() {
    this.restoreRate();
    this.room = undefined;
    this.connected = false;
    this.estimate = undefined;
    this.lastSample = undefined;
    this.profile = undefined;
    this.signal = undefined;
    this.reported = undefined;
    this.recoveringSince = undefined;
    this.commandTimes = [];
    this.operation.clear();
    this.buffer.reset();
    this.resetPlayback(true);
    this.adapter.observeFrames?.(false);
    this.cancelScheduled();
    clearTimeout(this.timer);
    this.timer = undefined;
  }

  private schedule() {
    this.cancelScheduled();
    const room = this.room;
    const clock = this.serverNow();
    if (!this.connected || clock === undefined || room?.playback.phase !== 'scheduled' || this.hidden()) return;
    const delay = room.playback.at_ms - clock - this.compensation(room, this.adapter.sample(), true);
    if (delay > 0 && delay <= 1500) this.scheduled = setTimeout(() => this.reconcile(), Math.max(1, Math.ceil(delay)));
  }

  private serverNow(at = monotonicTime()) {
    const estimate = this.estimate;
    if (!estimate || Math.abs(at - estimate.measuredAt) > CLOCK_TTL_MS) return;
    return at + estimate.offset + (at - estimate.measuredAt) * estimate.skew;
  }

  private mode(room: RoomState): SyncMode {
    return room.sync_mode ?? (room.settings.strict ? 'strict' : 'continuous');
  }

  private hidden() { return typeof document !== 'undefined' && document.visibilityState === 'hidden'; }

  private compensation(room: RoomState, sample: Sample, visible: boolean) {
    if (!visible || room.sync_engine !== SYNC_ENGINE || !sample.capabilities?.frame_metrics
        || this.commandTimes.length < 2 || (this.estimate?.uncertainty ?? Infinity) > 120) return 0;
    return Math.min(120, median(this.commandTimes));
  }

  private play(room: RoomState, sample: Sample, now: number, eligible: boolean) {
    if (this.playAttempt && now - this.playAttempt.at < 2000) return;
    if (this.attempts >= 2) {
      this.autoplayBlocked = true;
      this.playAttempt = undefined;
      this.report('playback_error', room.media);
      this.feedback('playbackBlocked');
      return;
    }
    this.attempts++;
    const attempt = { revision: room.playback.revision, at: now, position: sample.position,
      frameCount: sample.frame?.count ?? 0, eligible };
    this.playAttempt = attempt;
    this.operation.expect('play', now);
    if (!this.hidden() && sample.capabilities?.frame_metrics) this.adapter.observeFrames?.(true);
    void this.adapter.play().catch(() => {
      if (this.playAttempt !== attempt || this.room?.playback.revision !== attempt.revision || !this.connected) return;
      this.playAttempt = undefined;
      this.autoplayBlocked = true;
      this.feedback('playbackBlocked');
      this.report('playback_error', room.media);
    });
  }

  private observeProgress(sample: Sample, now: number) {
    const previous = this.lastProgress;
    const movement = previous ? sample.position - previous.position : 0;
    if (!previous || Math.abs(movement) > 0.025) this.lastProgress = { position: sample.position, at: now };
    if (previous && now - previous.at < 2500 && movement > 0.025) {
      this.observedStart = true;
      this.attempts = 0;
    }
  }

  private observeStart(room: RoomState, sample: Sample, now: number, clock: number | undefined) {
    if (sample.paused || sample.seeking) return;
    const attempt = this.playAttempt;
    if (!attempt) return;
    const frame = sample.frame;
    const presented = frame && frame.presentedAt >= attempt.at && frame.count > attempt.frameCount
      && frame.position >= attempt.position - 0.08;
    if (!presented && sample.position - attempt.position <= 0.025) return;
    this.observedStart = true;
    this.attempts = 0;
    this.playAttempt = undefined;
    const observedAt = presented ? frame.presentedAt : now;
    const latency = observedAt - attempt.at;
    if (presented && latency <= 1500) this.commandTimes = [...this.commandTimes.slice(-4), latency];
    if (!attempt.eligible || clock === undefined) return;
    const presentedAt = Math.round(clock - (now - observedAt));
    this.startDelay ??= Math.max(0, presentedAt - room.playback.at_ms);
    if (room.sync_engine === SYNC_ENGINE && sample.capabilities?.scheduled_playback
        && this.acknowledged !== attempt.revision && latency < 2000) {
      this.acknowledged = attempt.revision;
      this.send({ type: 'start_ack', revision: attempt.revision, presented_at_ms: presentedAt });
    }
  }

  private reportHealth(room: RoomState, sample: Sample, now: number, clock: number | undefined) {
    if (room.sync_engine !== SYNC_ENGINE || !sample.capabilities || clock === undefined || !this.estimate || !this.freshSnapshot) return;
    const risk = this.health.state === 'at_risk' || this.health.state === 'critical';
    const previous = this.signal;
    const elapsed = previous ? now - previous.at : Infinity;
    const interval = risk || risk !== previous?.risk || room.playback.revision !== previous?.revision ? 800 : 8000;
    if (elapsed < interval) return;
    const limit = (value: number, max: number) => Math.min(max, Math.max(0, Math.round(value)));
    const timing: SyncTiming = {
      rtt_ms: limit(this.estimate.latency, 4000),
      jitter_ms: limit(this.estimate.jitter, 1000),
      uncertainty_ms: limit(this.estimate.uncertainty, 4000),
      command_ms: this.commandTimes.length ? limit(median(this.commandTimes), 2000) : 0,
      hidden: this.hidden(),
    };
    this.signal = { at: now, risk, revision: room.playback.revision };
    this.send({ type: 'sync_health', revision: room.playback.revision, observed_at_ms: Math.round(clock),
      risk, confidence: Math.round(this.health.confidence), timing });
  }

  private resetPlayback(allowSeek: boolean) {
    this.drift.reset(allowSeek);
    this.restoreRate();
    this.cancelScheduled();
    this.playAttempt = undefined;
    this.lastProgress = undefined;
    this.attempts = 0;
    this.observedStart = false;
    this.startDelay = undefined;
  }

  private publish(state: RecoveryState, sample?: Sample, drift?: number, correction: Correction = 'observe') {
    const clock = this.serverNow() === undefined ? undefined : this.estimate;
    const status: SyncStatus = { state, health: this.health, clock, quality: connectionQuality(clock), drift, correction,
      capabilities: sample?.capabilities, startDelay: this.startDelay, engine: this.room?.sync_engine ?? 1 };
    this.status(status);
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
    if (this.adapter.restoreRate) this.adapter.restoreRate();
    else if (Math.abs(this.adapter.sample().rate - this.rate) < 0.02) this.adapter.rate(this.originalRate);
    this.rate = undefined;
    this.originalRate = undefined;
  }
}
