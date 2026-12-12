import type { Sample } from './adapters/media';
import type { Playback, SyncMode } from './protocol/generated';

export const SYNC_ENGINE = 2;
export const CLOCK_TTL_MS = 20_000;
export const monotonicTime = () => performance.timeOrigin + performance.now();

export function median(values: number[]): number {
  const ordered = values.toSorted((a, b) => a - b);
  const middle = Math.floor(ordered.length / 2);
  return (ordered[middle]! + ordered[(ordered.length - 1) >> 1]!) / 2;
}

export interface ClockEstimate {
  offset: number;
  latency: number;
  jitter: number;
  uncertainty: number;
  measuredAt: number;
  skew: number;
}

export type ConnectionQuality = 'good' | 'fair' | 'poor' | 'unknown';

export function connectionQuality(clock?: ClockEstimate): ConnectionQuality {
  if (!clock) return 'unknown';
  const delay = Math.max(clock.uncertainty, clock.latency / 2 + clock.jitter);
  if (delay > 350) return 'poor';
  if (delay > 120) return 'fair';
  return 'good';
}

export class ClockEstimator {
  private samples: { latency: number; offset: number; at: number }[] = [];
  private jitter = 0;

  observe(sent: number, received: number, server: number): ClockEstimate | undefined {
    const latency = received - sent;
    if (!Number.isFinite(latency) || latency < 0 || latency > 4000 || !Number.isSafeInteger(server)) return;
    this.samples = this.samples.filter(sample => received - sample.at <= CLOCK_TTL_MS).slice(-7);
    const previous = this.samples.at(-1);
    this.jitter = previous ? 0.75 * this.jitter + 0.25 * Math.abs(latency - previous.latency) : 0;
    this.samples.push({ latency, offset: server - (sent + latency / 2), at: received });
    const ordered = this.samples.toSorted((a, b) => a.latency - b.latency);
    const best = ordered[0]!;
    const trusted = ordered.filter(sample => sample.latency <= best.latency + Math.max(8, best.latency * 0.25)).slice(0, 3);
    const offset = median(trusted.map(sample => sample.offset));
    const spread = Math.max(...trusted.map(sample => Math.abs(sample.offset - offset)));
    const measuredAt = Math.max(...trusted.map(sample => sample.at));
    const oldest = trusted.reduce((first, next) => first.at < next.at ? first : next);
    const newest = trusted.find(sample => sample.at === measuredAt)!;
    const elapsed = measuredAt - oldest.at;
    const difference = newest.offset - oldest.offset;
    const skew = elapsed >= 6000 && Math.abs(difference) > Math.max(oldest.latency, newest.latency)
      ? Math.max(-0.0005, Math.min(0.0005, difference / elapsed)) : 0;
    const uncertainty = Math.max(4, best.latency / 2 + spread + (received - measuredAt) * 0.001);
    return { offset, latency: best.latency, jitter: this.jitter, uncertainty, measuredAt, skew };
  }

  reset() { this.samples = []; this.jitter = 0; }
}

export type BufferState = 'unknown' | 'healthy' | 'degraded' | 'at_risk' | 'critical' | 'buffering' | 'recovering';
export interface BufferHealth {
  state: BufferState;
  confidence: number;
  ahead?: number;
  exhaustion?: number;
}

const bufferDefaults = { observations: 5, lookahead: 5, lowWater: 1.25, recovered: 3, confirms: 3 };

export class BufferHealthModel {
  private previous?: { now: number; position: number; ahead: number };
  private rates: number[] = [];
  private consumption = 0;
  private riskCount = 0;
  private recovering = false;
  private health: BufferHealth = { state: 'unknown', confidence: 0 };

  constructor(private readonly policy = bufferDefaults) {}

  observe(sample: Sample, now: number, visible: boolean, held = false): BufferHealth {
    if (sample.readiness === 'buffering') {
      this.reset();
      this.recovering = true;
      return this.health = { state: 'buffering', confidence: 100, ahead: sample.bufferAhead };
    }
    const ahead = sample.bufferAhead;
    const remaining = sample.duration - sample.position;
    if (!visible || sample.readiness !== 'ready' || sample.seeking || !Number.isFinite(ahead) || ahead! < 0
        || !Number.isFinite(remaining) || !Number.isFinite(sample.rate) || remaining <= 0.1) {
      this.reset();
      return this.health;
    }
    if (ahead! >= remaining - 0.15) {
      this.reset();
      return this.health = { state: 'healthy', confidence: 100, ahead };
    }
    if (sample.paused) {
      if ((held || this.recovering) && ahead! < Math.min(this.policy.recovered, remaining)) {
        if (held && (this.health.state === 'at_risk' || this.health.state === 'critical')) return { ...this.health, ahead };
        return this.health = { state: 'recovering', confidence: 0, ahead };
      }
      this.reset();
      return this.health = { state: 'unknown', confidence: 0, ahead };
    }

    const previous = this.previous;
    const elapsed = previous ? (now - previous.now) / 1000 : 0;
    if (previous && elapsed < 0.18) return this.health;
    this.previous = { now, position: sample.position, ahead: ahead! };
    const progress = previous ? sample.position - previous.position : 0;
    if (!previous || elapsed > 2.5 || progress < -0.05 || progress > elapsed * Math.max(0.25, sample.rate) + 0.4) {
      this.rates = [];
      this.riskCount = 0;
      this.consumption = Math.max(0, sample.rate);
      return this.health = { state: this.recovering ? 'recovering' : 'unknown', confidence: 0, ahead };
    }
    this.consumption = this.consumption * 0.65 + Math.max(0, progress / elapsed) * 0.35;
    const replenish = (ahead! - previous.ahead + progress) / elapsed;
    if (replenish >= -0.5) {
      this.rates.push(Math.min(12, Math.max(0, replenish)));
      if (this.rates.length > this.policy.observations) this.rates.shift();
    } else {
      this.rates = [];
      this.riskCount = 0;
      return this.health = { state: 'degraded', confidence: 0, ahead };
    }
    const delivery = median(this.rates);
    const deviation = median(this.rates.map(rate => Math.abs(rate - delivery)));
    const predicted = this.consumption - delivery > 0.15 ? ahead! / (this.consumption - delivery) : undefined;
    const confidence = Math.max(0, Math.min(100, 25 + this.rates.length * 15 - Math.round(deviation * 18)));
    const draining = predicted !== undefined && predicted <= this.policy.lookahead;
    const risk = confidence >= 70 && draining;
    this.riskCount = risk ? Math.min(this.policy.confirms, this.riskCount + 1) : 0;
    if (ahead! >= this.policy.recovered) this.recovering = false;
    const state = this.riskCount >= this.policy.confirms ? (predicted! <= 1.25 ? 'critical' : 'at_risk')
      : this.recovering ? 'recovering' : draining || ahead! < this.policy.lowWater ? 'degraded' : 'healthy';
    return this.health = { state, confidence, ahead, exhaustion: predicted };
  }

  reset() {
    this.previous = undefined;
    this.rates = [];
    this.riskCount = 0;
    this.recovering = false;
    this.health = { state: 'unknown', confidence: 0 };
  }
}

export type Correction = 'observe' | 'rate' | 'seek';
export class DriftController {
  private previous?: { drift: number; at: number };
  private consistent = 0;
  private lastRate = -Infinity;
  private lastSeek = -Infinity;

  decide({ drift, now, uncertainty, aligning, moving, canRate, atRisk, correcting, visible }: {
    drift: number; now: number; uncertainty: number; aligning: boolean; moving: boolean;
    canRate: boolean; atRisk: boolean; correcting: boolean; visible: boolean;
  }): Correction {
    const absolute = Math.abs(drift);
    const previous = this.previous;
    if (!previous || now - previous.at >= 180) {
      this.consistent = previous && now - previous.at < 2500 && Math.sign(previous.drift) === Math.sign(drift)
        && absolute >= Math.abs(previous.drift) - 0.12 ? Math.min(5, this.consistent + 1) : 1;
      this.previous = { drift, at: now };
    }
    if ((!visible || uncertainty > 600) && moving) return 'observe';
    const uncertaintySeconds = uncertainty / 1000;
    const seekThreshold = aligning || !moving ? 0.22 : canRate ? 1.5 : 0.6;
    if (now - this.lastSeek >= (aligning || !moving ? 1750 : 4500)
        && absolute >= seekThreshold + uncertaintySeconds
        && (aligning || !moving || absolute >= 3 || this.consistent >= 3)
        && (aligning || !atRisk || !moving)) {
      this.lastSeek = now;
      return 'seek';
    }
    if (moving && canRate && !(atRisk && drift > 0) && now - this.lastRate >= 900
        && absolute >= (correcting ? 0.085 : 0.15) + uncertaintySeconds
        && (correcting || this.consistent >= 2)) {
      this.lastRate = now;
      return 'rate';
    }
    return 'observe';
  }

  reset(allowSeek: boolean) {
    this.previous = undefined;
    this.consistent = 0;
    this.lastRate = -Infinity;
    if (allowSeek) this.lastSeek = -Infinity;
  }
}

export type RecoveryState = 'monitoring' | 'synchronized' | 'at_risk' | 'degraded' | 'buffering'
  | 'recovering' | 'realigning' | 'disconnected' | 'reconnecting';

export function recoveryState(playback: Playback, mode: SyncMode, health: BufferHealth, clock: boolean,
  drift: number | undefined, uncertainty: number, correcting: boolean, held: boolean): RecoveryState {
  if (held || health.state === 'recovering') return 'recovering';
  if (health.state === 'buffering') return 'buffering';
  if (health.state === 'at_risk' || health.state === 'critical') return 'at_risk';
  if (playback.intent !== 'play' || playback.phase === 'blocked' || playback.phase === 'waiting') return 'monitoring';
  if (!clock || uncertainty > 350) return 'degraded';
  if (correcting || (drift !== undefined && Math.abs(drift) >= (mode === 'continuous' ? 0.35 : 0.5))) return 'realigning';
  if (drift !== undefined && Math.abs(drift) + uncertainty / 1000 <= 0.15) return 'synchronized';
  return 'monitoring';
}
